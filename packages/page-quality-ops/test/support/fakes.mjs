export class FakeClock {
  constructor(start = Date.UTC(2026,11,3)) { this.value = start; }
  now = () => this.value;
  advance(ms) { this.value += ms; }
}

export class FakeHost {
  constructor() {
    this.rows = ['A','B'].map(key => ({accountKey:key, instance:'lab', provider:'codex', hostId:key, kind:'oauth',
      pin:`codex/${key}`, user:`${key}@example.test`, label:`ChatGPT ${key}`, observedOn:true,
      models:[{id:'gpt-test',levels:['medium','high']}]}));
    this.status = {login:'ok',cooldown:'clear',providerOn:true,quota:{five:{state:'ok'},week:{state:'ok'}}};
    this.capabilities = {probe:{maxWire:1,coversHostRetries:true,accountBoundVerdict:true}};
    this.calls = [];
    this.writes = [];
    this.probeReply = {outcome:'pass'};
    this.textReply = {outcome:'completed',text:'21'};
  }
  async listAccounts() { return structuredClone(this.rows); }
  async eligibility() { return structuredClone(this.status); }
  async readRouting(key) { return structuredClone(this.rows.find(row => row.accountKey === key)); }
  async setRouting(key, enabled) {
    this.rows.find(row => row.accountKey === key).observedOn = enabled;
    this.writes.push([key,enabled]);
    return this.readRouting(key);
  }
  async probeOnce(account) { this.calls.push([account.accountKey,'probe']); return this.probeReply; }
  async runPinned(account, settings, input, instructions) {
    this.calls.push([account.accountKey,instructions.includes('HTML') ? 'html' : 'candy']);
    return this.textReply;
  }
}
