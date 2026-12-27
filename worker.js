// Two Strangers matching Worker — Cloudflare Durable Objects (free plan, no card).
// Deploy this as a standalone Worker named "twostrangers-match", then bind it in
// both Pages projects (twostrangerschat + strangetalk) as Durable Object binding
// MATCH -> class MatchRoom, script twostrangers-match. See README.md.
import { MatchCore } from './match-core.js';

const COUNTRY_NAMES = {EG:'Egypt',SA:'Saudi Arabia',AE:'United Arab Emirates',KW:'Kuwait',QA:'Qatar',BH:'Bahrain',OM:'Oman',JO:'Jordan',LB:'Lebanon',SY:'Syria',IQ:'Iraq',YE:'Yemen',PS:'Palestine',MA:'Morocco',DZ:'Algeria',TN:'Tunisia',LY:'Libya',SD:'Sudan',US:'United States',GB:'United Kingdom',FR:'France',DE:'Germany',ES:'Spain',IT:'Italy',PT:'Portugal',NL:'Netherlands',TR:'Turkey',RU:'Russia',UA:'Ukraine',IN:'India',PK:'Pakistan',BD:'Bangladesh',ID:'Indonesia',MY:'Malaysia',PH:'Philippines',TH:'Thailand',VN:'Vietnam',JP:'Japan',KR:'South Korea',CN:'China',BR:'Brazil',MX:'Mexico',AR:'Argentina',CA:'Canada',AU:'Australia'};

export class MatchRoom {
  constructor(state, env) {
    this.state = state; this.env = env; this.core = null; this.wrappers = new Map();
  }
  ensureCore() {
    if (this.core) { this.core.ownerToken = this.env.OWNER_TOKEN || this.core.ownerToken || ''; return this.core; }
    const storage = { get: k => this.state.storage.get(k), put: (k, v) => this.state.storage.put(k, v) };
    this.core = new MatchCore(storage, { ownerToken: this.env.OWNER_TOKEN || '' });
    const list = this.state.getWebSockets().map(ws => this.wrap(ws));
    this.core.restore(list);
    return this.core;
  }
  wrap(ws) {
    if (this.wrappers.has(ws)) return this.wrappers.get(ws);
    const att = ws.deserializeAttachment() || {};
    const w = {
      id: att.id, peerId: att.peerId || null,
      meta: { uid: att.uid || '', owner: att.owner || '', country: att.country || null, ip: att.ip || '' },
      recent: [], rate: [],
      send: d => { try { ws.send(d); } catch (e) {} },
      close: () => { try { ws.close(); } catch (e) {} },
      persist: () => { try { ws.serializeAttachment({ id: w.id, peerId: w.peerId, uid: w.meta.uid, owner: w.meta.owner, country: w.meta.country, ip: w.meta.ip }); } catch (e) {} },
    };
    this.wrappers.set(ws, w);
    return w;
  }
  async fetch(request) {
    const url = new URL(request.url);
    const core = this.ensureCore();
    if (url.pathname === '/refcount') {
      return Response.json({ count: await core.refcount(url.searchParams.get('id') || '') });
    }
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('ok');
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    const cf = request.cf || {};
    const code = cf.country || '';
    const w = this.wrap(server);
    w.meta.country = code ? { code, name: COUNTRY_NAMES[code] || code } : null;
    w.meta.ip = request.headers.get('cf-connecting-ip') || '';
    this.state.acceptWebSocket(server);
    w.persist();
    await core.attach(w);
    return new Response(null, { status: 101, webSocket: client });
  }
  async webSocketMessage(ws, message) {
    const core = this.ensureCore();
    const w = this.wrap(ws);
    if (!core.sockets.has(w)) core.restore([w]);
    await core.message(w, typeof message === 'string' ? message : '');
    w.persist();
  }
  async webSocketClose(ws) {
    const core = this.ensureCore();
    core.close(this.wrap(ws));
    this.wrappers.delete(ws);
  }
  async webSocketError(ws) { return this.webSocketClose(ws); }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/ws' || url.pathname === '/refcount' || url.pathname === '/') {
      const id = env.MATCH.idFromName('global');
      return env.MATCH.get(id).fetch(request);
    }
    return new Response('Two Strangers match server', { headers: { 'content-type': 'text/plain' } });
  }
};
