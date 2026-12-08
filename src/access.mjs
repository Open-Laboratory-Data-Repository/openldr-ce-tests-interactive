// Who may use the page. Loopback is the operator. On the Tailscale address, tailscaled is asked for both
// socket ends' identities (request headers cannot identify a peer), as agent-relay's tailnet.mjs does.
import http from 'node:http';
import os from 'node:os';

function ownerOf(address) {
  return new Promise((resolve, reject) => {
    const req = http.get({
      socketPath: '/var/run/tailscale/tailscaled.sock',
      host: 'local-tailscaled.sock',
      path: '/localapi/v0/whois?' + new URLSearchParams({ addr: address }),
      signal: AbortSignal.timeout(2500),
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('error', reject);
      res.on('end', () => {
        try {
          if (res.statusCode !== 200) return resolve(null);
          const { Node: node, UserProfile: user } = JSON.parse(body);
          resolve(!node?.Tags?.length && Number.isSafeInteger(user?.ID) && user.ID > 0 &&
            node?.User === user.ID ? user.ID : null);
        } catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
  });
}

// The Tailscale user ID when both ends belong to the same person, else null.
export async function tailnetIdentity(socket, lookup = ownerOf) {
  try {
    const [local, peer] = await Promise.all([
      lookup(socket.localAddress),
      lookup(socket.remoteAddress + ':' + socket.remotePort),
    ]);
    return local && local === peer ? `tailscale:${local}` : null;
  } catch { return null; }
}

export async function sameTailnetOwner(socket, lookup = ownerOf) {
  return (await tailnetIdentity(socket, lookup)) !== null;
}

// A write must come from one of the page's own origins, matched whole.
export function originAllowed(origin, allowed) {
  return typeof origin === 'string' && allowed.includes(origin);
}

// Listens on tailscale0's IPv4 address and rebinds when it changes. makeServer gets the address, so each
// listener knows its own origin.
export function serveTailnet(port, makeServer, onBound = () => {}) {
  let server;
  let bound;
  function reconcile() {
    const addresses = os.networkInterfaces().tailscale0 || [];
    const address = addresses.find((a) => a.family === 'IPv4' && !a.internal)?.address;
    if (address === bound) return;
    onBound(null);
    if (server) {
      server.close();
      server.closeAllConnections();
      server = undefined;
    }
    bound = address;
    if (!address) return;
    const next = makeServer(address);
    server = next;
    next.on('error', (error) => {
      console.error('Tailscale listener:', error.message);
      if (server === next) { bound = undefined; onBound(null); }
    });
    next.listen(port, address, () => {
      if (server !== next) return;
      onBound(`http://${address}:${port}`);
    });
  }
  reconcile();
  const timer = setInterval(reconcile, 5000);
  return () => {
    clearInterval(timer);
    onBound(null);
    server?.close();
    server?.closeAllConnections();
  };
}
