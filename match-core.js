// Two Strangers match core — transport-agnostic.
// Used by the Cloudflare Durable Object (worker.js) and by the local Node test.
// Socket interface: { send(string), close(), meta:{uid,owner,country:{code,name},ip} }
const RELAY = new Set(['msg','voice','typing','yt','ytsearch','ytmove','ytstate','karaoke','karaokeclose','web','websearch','webopen','webclose','game','guess','guessq','draw','rtc','story','storyctl','gift','react','tsvideo']);
const LINK_RE = /(https?:\/\/|www\.)[^\s]+|[a-z0-9-]+\.(com|net|org|io|link|cv|me|info|xyz|online|site|app|dev|co|eg|sa|ae|kw|qa|bh|om|jo|lb|sy|iq|ye|ps|ma|dz|tn|ly|sd)\b/i;

export class MatchCore {
  // storage: { get(key)->Promise<any>, put(key,val)->Promise, } (DO storage or Map shim)
  constructor(storage, opts={}) { this.storage=storage; this.ownerToken=opts.ownerToken||''; this.waiting=null; this.rooms=new Map(); this.peers=new Map(); this.sockets=new Set(); }
  send(s,obj){ try{ s.send(JSON.stringify(obj)); }catch(e){} }
  online(){ for(const s of this.sockets) this.send(s,{t:'online',count:this.sockets.size}); }
  async attach(s){
    this.sockets.add(s); s.meta=s.meta||{}; s.recent=s.recent||[]; s.rate=[]; if(!s.id)s.id=Math.random().toString(36).slice(2)+Date.now().toString(36);
    if(s.meta.country&&s.meta.country.code) this.send(s,{t:'selfcountry',code:s.meta.country.code});
    this.online();
  }
  pair(a,b){
    this.peers.set(a,b); this.peers.set(b,a); a.peerId=b.id; b.peerId=a.id; if(a.persist)a.persist(); if(b.persist)b.persist();
    // matched to BOTH first: vip before matched gets wiped by the client's
    // messages clear on matched (owner banner vanished on the owner side).
    for(const [x,y] of [[a,b],[b,a]]) this.send(x,{t:'matched',country:y.meta.country||null});
    for(const [x,y] of [[a,b],[b,a]]) this.vip(x,y);
  }
  async vip(to,about){
    let tier=null;
    if(this.ownerToken&&about.meta.owner&&about.meta.owner===this.ownerToken) tier='owner';
    else if(about.meta.uid){ const n=(await this.storage.get('ref:'+about.meta.uid))||0; tier=n>=10?'gold':n>=5?'silver':n>=3?'bronze':null; }
    if(tier){ this.send(to,{t:'vip',tier,country:about.meta.country||null});
      // Owner entrance shows on BOTH sides (owner + partner), per spec.
      if(tier==='owner'&&to!==about) this.send(about,{t:'vip',tier,country:about.meta.country||null}); }
  }
  unpair(s,notify=true){
    const p=this.peers.get(s); this.peers.delete(s); s.peerId=null; if(s.persist)s.persist(); if(p){p.peerId=null; if(p.persist)p.persist();}
    if(p){ this.peers.delete(p); if(notify) this.send(p,{t:'partner_left'}); }
    if(this.waiting===s) this.waiting=null;
    for(const [code,r] of this.rooms){ if(r===s) this.rooms.delete(code); }
  }
  async message(s,raw){
    let m; try{ m=JSON.parse(raw); }catch(e){ return; }
    if(!m||typeof m.t!=='string') return;
    // rate limit: 30 msgs / 5s (typing/rtc/draw exempt-ish: higher cap)
    const now=Date.now(); s.rate=s.rate.filter(t=>now-t<5000); s.rate.push(now);
    const cap=(m.t==='typing'||m.t==='rtc'||m.t==='draw')?300:60;
    if(s.rate.length>cap){ if(m.t==='msg') this.send(s,{t:'slow_down'}); return; }
    switch(m.t){
      case 'ping': return;
      case 'uid': s.meta.uid=String(m.uid||'').slice(0,64); s.meta.owner=String(m.owner||'').slice(0,128); return;
      case 'session': return; // v420: no return-to-same-chat; token ignored by design
      case 'ref': { const to=String(m.to||'').slice(0,64);
        if(to&&to!==s.meta.uid){ const key='refdone:'+s.meta.uid; if(!(await this.storage.get(key))){ await this.storage.put(key,1);
          await this.storage.put('ref:'+to,((await this.storage.get('ref:'+to))||0)+1); } } return; }
      case 'find': {
        if(this.peers.has(s)) return;
        const w=this.waiting;
        if(w&&w!==s&&this.sockets.has(w)&&!this.peers.has(w)){ this.waiting=null; this.pair(s,w); }
        else { this.waiting=s; this.send(s,{t:'searching'}); }
        return; }
      case 'room': { const code=String(m.code||'').slice(0,128); if(!code) return;
        const other=this.rooms.get(code);
        if(other&&other!==s&&this.sockets.has(other)&&!this.peers.has(other)){ this.rooms.delete(code); this.pair(s,other); }
        else { this.rooms.set(code,s); this.send(s,{t:'searching'}); }
        return; }
      case 'cancel': if(this.waiting===s)this.waiting=null; for(const [c,r] of this.rooms) if(r===s)this.rooms.delete(c); return;
      case 'leave': this.unpair(s); return;
      case 'report': return this.report(s);
      default: {
        if(!RELAY.has(m.t)) return;
        const p=this.peers.get(s); if(!p){ if(m.t==='msg') this.send(s,{t:'no_partner'}); return; }
        if(m.t==='msg'){
          if(typeof m.text!=='string') return;
          if(LINK_RE.test(m.text)){ this.send(s,{t:'link_blocked'}); return; }
          s.recent.push(m.text.slice(0,500)); if(s.recent.length>30)s.recent.shift();
        }
        if(m.t==='voice'&&typeof m.data==='string'&&m.data.length>3000000) return;
        this.send(p,m);
      }
    }
  }
  async report(s){
    const p=this.peers.get(s); if(!p) return;
    this.unpair(s,false);
    this.send(p,{t:'reported'});
    this.send(s,{t:'partner_left'});
  }
  close(s){ this.unpair(s); this.sockets.delete(s); this.online(); }
  restore(list){ for(const s of list){ this.sockets.add(s); s.meta=s.meta||{}; s.recent=s.recent||[]; s.rate=[]; }
    for(const s of list){ if(s.peerId){ const p=list.find(x=>x.id===s.peerId); if(p) this.peers.set(s,p); } } }
  async refcount(id){ return (await this.storage.get('ref:'+String(id||'').slice(0,64)))||0; }
}
