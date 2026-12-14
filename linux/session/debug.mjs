// The CDP pipe belongs to the launcher, never the network. Each client gets
// its own disposable flattened session, including Playwright's child targets.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';

export function chromiumPipe(input, output) {
  let next = 0, buffer = '';
  const pending = new Map(), sessions = new Map();
  const send = message => input.write(JSON.stringify(message) + '\0');
  function call(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++next;
      const timer = setTimeout(() => { pending.delete(id); reject(Error('Companion timed out')); }, 5000);
      pending.set(id, message => {
        clearTimeout(timer);
        if (message.error) reject(Error('Debugger unavailable'));
        else resolve(message.result);
      });
      send({ id, method, params });
    });
  }
  function dispatch(message) {
    const { sessionId, id, method, params } = message;
    if (!sessionId) {
      pending.get(id)?.(message);
      pending.delete(id);
      return;
    }
    const client = sessions.get(sessionId);
    if (!client) return;
    if (method === 'Target.attachedToTarget') sessions.set(params.sessionId, client);
    if (method === 'Target.detachedFromTarget') sessions.delete(params.sessionId);
    if (sessionId === client.root) delete message.sessionId;
    client.send(JSON.stringify(message));
  }
  output.setEncoding('utf8').on('data', chunk => {
    const messages = (buffer + chunk).split('\0');
    buffer = messages.pop();
    for (const message of messages) dispatch(JSON.parse(message));
  });

  async function connect(client, targetId) {
    // Don't lose the client's first command during the asynchronous attach.
    client.pause();
    client.on('error', () => client.terminate());
    const { sessionId } = targetId
      ? await call('Target.attachToTarget', { targetId, flatten: true })
      : await call('Target.attachToBrowserTarget');
    function detach() {
      for (const [id, owner] of sessions) if (owner === client) sessions.delete(id);
      call('Target.detachFromTarget', { sessionId }).catch(() => {});
    }
    if (client.readyState !== client.OPEN) return detach();
    client.root = sessionId;
    sessions.set(sessionId, client);
    client.once('close', detach);
    client.on('message', bytes => {
      try {
        const message = JSON.parse(bytes.toString());
        message.sessionId ??= sessionId;
        if (sessions.get(message.sessionId) !== client || message.method === 'Browser.close') return client.terminate();
        send(message);
      } catch { client.terminate(); }
    });
    client.resume();
  }
  return { call, connect };
}

// Only accept direct local clients owned by this login, never web origins.
function sameUser(socket) {
  const address = port => '0100007F:' + port.toString(16).padStart(4, '0').toUpperCase();
  try {
    return readFileSync('/proc/net/tcp','utf8').trim().split('\n').some(line => {
      const fields = line.trim().split(/\s+/);
      return fields[1] === address(socket.remotePort) && fields[2] === address(socket.localPort)
        && fields[3] === '01' && fields[7] === String(process.getuid());
    });
  } catch { return false; }
}

export async function listen(pipe, port) {
  const server = createServer(), clients = new WebSocketServer({ noServer: true });
  const root = '/devtools/browser/' + randomUUID();
  let host, stopped = false;
  const allowed = req => !stopped && req.headers.host === host && !('origin' in req.headers)
    && !('sec-fetch-site' in req.headers) && req.method === 'GET';
  server.on('connection', socket => { if (!sameUser(socket)) socket.destroy(); });
  server.on('request', async (req, res) => {
    if (!allowed(req)) return res.writeHead(403).end();
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (/^\/json\/version\/?$/.test(req.url)) {
        const version = await pipe.call('Browser.getVersion');
        res.end(JSON.stringify({ Browser: version.product, 'Protocol-Version':version.protocolVersion,
          webSocketDebuggerUrl:'ws://' + host + root }));
      } else if (req.url === '/json/list' || req.url === '/json') {
        const { targetInfos } = await pipe.call('Target.getTargets');
        res.end(JSON.stringify(targetInfos.map(({ targetId:id, type, url, title }) =>
          ({ id, type, url, title, webSocketDebuggerUrl:'ws://' + host + '/devtools/page/' + id }))));
      } else res.writeHead(404).end();
    } catch { res.writeHead(503).end(); }
  });
  server.on('upgrade', (req, socket, head) => {
    const page = /^\/devtools\/page\/([a-zA-Z0-9-]+)$/.exec(req.url);
    if (!allowed(req) || !(req.url === root || page)) return socket.destroy();
    clients.handleUpgrade(req, socket, head, client => {
      pipe.connect(client, page?.[1]).catch(() => client.terminate());
    });
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  port = server.address().port;
  host = '127.0.0.1:' + port;
  return {
    port,
    close() {
      stopped = true;
      for (const client of clients.clients) client.terminate();
      server.close();
      server.closeAllConnections();
    }
  };
}
