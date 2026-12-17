// node --test tests/plan.test.cjs
// Exercise the distributed IIFE against a tiny TIM adapter. No browser, network or credentials.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const bundle = new vm.Script(readFileSync(join(__dirname, '../assets/timesheet-copilot.v1.1.js'), 'utf8'));
const A = '90000001', B = '90000002', C = '90000003';
const monday = '2026-12-14', end = '2026-12-18';
const header = 'Time Type\tType\tEngCode\tActivity\tDescription\tTransactionDate\tChargeHours\tTransactionCycleDate\tAmendStatusDesc\tLoc1\tLoc2';
const item = (changes = {}) => ({
  timeType: '01', type: 'C', engCode: A, activity: '0001', description: '核对',
  loc1: 'CHN', loc2: 'CHANGSHA', monday: '8.0', ...changes,
});
function ledger(...entries) {
  return [header, ...entries.map(input => {
    const r = item(input);
    return [r.timeType, r.type, r.engCode, r.activity, r.description, r.date ?? monday,
      r.hours ?? 8, r.week ?? end, r.amend, r.loc1, r.loc2].join('\t');
  })].join('\n');
}

function setup(rows = [item()], session = new Map()) {
  const model = {
    $data: { tableData: rows, timesheetId: 18, timesheetHeader: end, topData: [{ timesheetHeader: 'Total Time', total: '8.0' }] },
    $set: (obj, key, val) => { obj[key] = val; },
    addRow() { this.$data.tableData.push({}); },
  };
  class MockXHR {
    open(method, path) { this.url = new URL(path, 'https://mock.invalid'); }
    setRequestHeader() {}
    send() {
      const { pathname, searchParams } = this.url;
      let data;
      if (pathname.endsWith('/my-eng')) data = [A, B, C].map(engCode => ({ engCode }));
      else if (pathname.endsWith('/get-code-status')) data = { engActivities: [
        { code: '0002' }, ...searchParams.get('engCode') === C ? [] : [{ code: '0001' }],
      ] };
      else if (pathname.endsWith('/dict_data/get')) data = ['CHANGSHA', 'SHANGHAI'].map(workLocationCode => ({ workLocationCode }));
      else throw Error('Unexpected URL '+pathname);
      this.status = 200;
      this.responseText = JSON.stringify({ code: 0, data });
      queueMicrotask(() => this.onload());
    }
  }
  const store = { getItem: k => session.get(k) ?? null, setItem: (k,v) => session.set(k,v), removeItem: k => session.delete(k) };
  const window = {};
  bundle.runInNewContext({
    window, console, XMLHttpRequest: MockXHR, sessionStorage: store, localStorage: store,
    document: { addEventListener() {}, querySelectorAll(sel) { return sel === '*' ? [{ __vue__: model }] : []; } },
    setTimeout, clearTimeout,
  });
  const api = window.__bomSmartFill;
  const preview = (plan, opts = {}) => api.previewOrApplyPlan(plan, plan.weeks[0], opts);
  const apply = async plan => {
    const initial = await preview(plan);
    if (initial.needConfirm) return preview(plan, { confirm: initial.signature });
    return initial;
  };
  return { api, data: model.$data, model, preview, apply, session, active: () => model.$data.tableData.filter(r => r.engCode) };
}

test('01 → 03 moves the same 8h once, with a distinct target; undo is isolated by sheet', async () => {
  const t = setup();
  const plan = t.api.buildPlan(ledger({}));
  plan.weeks[0].items[0].override = { timeType: '03' };
  const d = await t.preview(plan);
  assert.equal(d.expectedTotal, 8);
  assert.equal(d.clearRows, 1);
  assert.equal(d.newEntries.length, 1);
  assert.ok((await t.apply(plan)).applied);
  assert.equal(t.active().length, 1);
  assert.equal(t.active()[0].timeType, '03');
  assert.equal(t.active()[0].monday, '8.0');
  assert.equal(t.data.topData[0].total, '8.0');
  assert.ok((await t.apply(plan)).noop);
  t.data.timesheetId = 11;
  assert.throws(() => t.api.undo(), /可撤销/);
  t.data.timesheetId = 18;
  t.api.undo();
  assert.equal(t.active()[0].timeType, '01');
});

test('direct entry does not overwrite another time type, project type or location', async () => {
  const t = setup();
  const plan = t.api.buildPlan(ledger({ timeType: '03', hours: 2 }, { type: 'P', hours: 3 }, { loc2: 'SHANGHAI', hours: 4 }));
  const result = await t.apply(plan);
  assert.equal(result.added, 3);
  assert.equal(t.active().length, 4);
  assert.equal(t.active()[0].monday, '8.0');
  assert.equal(t.data.topData[0].total, '17.0');
});

test('moving to an existing destination preserves the previous balance', async () => {
  const t = setup([item(),item({ engCode: B, monday: '2.0' })]);
  const plan = t.api.buildPlan(ledger({ hours: 3 }));
  plan.weeks[0].items[0].override = { engCode: B };
  assert.equal((await t.apply(plan)).expectedTotal, 10);
  assert.equal(t.active()[0].monday, '5.0');
  assert.equal(t.active()[1].monday, '5.0');
  assert.ok((await t.apply(plan)).noop);
});

test('a rejected destination leaves the table, summary, undo stack and reset baseline untouched', async () => {
  const t = setup();
  const original = t.data.tableData;
  const plan = t.api.buildPlan(ledger({}));
  plan.weeks[0].items[0].override = { engCode: C };
  await assert.rejects(t.apply(plan), /0001/);
  assert.equal(t.data.tableData, original);
  assert.equal(t.active()[0].monday, '8.0');
  assert.equal(t.data.topData[0].total, '8.0');
  assert.throws(() => t.api.undo(), /可撤销/);
  assert.ok(t.api.forceResetWeek().noSnapshot);
});

test('stale confirmation, changed page during validation and rejected write never partially apply', async () => {
  const t = setup();
  const plan = t.api.buildPlan(ledger({ engCode: B, hours: 2 }));
  const d = await t.preview(plan);
  plan.weeks[0].items[0].netByDay.monday = 3;
  assert.ok((await t.preview(plan, { confirm: d.signature })).needConfirm);
  const d2 = await t.preview(plan);
  const pending = t.preview(plan, { confirm: d2.signature });
  t.data.tableData[0].monday = '7.0';
  await assert.rejects(pending, /已变化/);
  assert.equal(t.active().length, 1);
  assert.equal(t.active()[0].monday, '7.0');
  let first = true;
  t.model.$set = (obj, key, value) => { obj[key] = value; if (first) { first = false; throw Error('write rejected'); } };
  await assert.rejects(t.apply(plan), /恢复原表/);
  assert.equal(t.active().length, 1);
  assert.equal(t.active()[0].monday, '7.0');
});

test('a partial transfer is idempotent across reads, re-paste, row reordering, reinjection and undo', async () => {
  const t = setup();
  const data = ledger({ hours: 2, amend: 'Transfer Out' },{ engCode: B, hours: 2, amend: 'Transfer In' });
  const plan = t.api.buildPlan(data);
  const pre = await t.preview(plan, { preflight: true, table: t.active() });
  assert.equal(pre.expectedTotal, 8);
  assert.equal(t.active()[0].monday,'8.0');
  await t.apply(plan);
  assert.equal(t.active()[0].monday,'6.0');
  assert.equal(t.active()[1].monday,'2.0');
  assert.ok((await t.preview(plan, { preflight: true, table: t.active().reverse() })).noop);
  assert.ok((await t.apply(t.api.buildPlan(data))).noop);
  const other = setup(t.active(), t.session);
  assert.ok((await other.apply(other.api.buildPlan(data))).noop);
  assert.equal(other.active()[0].monday, '6.0');
  other.data.tableData.push(item({ engCode: C, activity: '0002' }));
  assert.ok((await other.apply(other.api.buildPlan(data))).blocked);
  t.api.undo();
  assert.equal(t.active()[0].monday, '8.0');
  await t.apply(plan);
  assert.equal(t.active()[0].monday, '6.0');
});

test('missing transfer source is skipped; excess debit and ambiguous choices do not write', async () => {
  const t = setup([item({ description: '甲' }), item({ description: '乙', monday: '4.0' })]);
  assert.ok((await t.apply(t.api.buildPlan(ledger({ engCode:B, hours:-2 })))).noop);
  assert.ok((await t.apply(t.api.buildPlan(ledger({ description:'甲', hours:-12 })))).blocked);
  const plan = t.api.buildPlan(ledger({ description:'丙', hours:2 }));
  const diff = await t.apply(plan);
  assert.ok(diff.blocked);
  assert.equal(diff.conflicts[0].candidates.length,2);
  assert.equal(t.active()[0].monday,'8.0');
  plan.weeks[0].items[0].match = { direct: diff.conflicts[0].candidates[1].key };
  assert.equal((await t.apply(plan)).expectedTotal,10);
  assert.equal(t.active()[0].description,'甲');
  assert.equal(t.active()[1].description,'丙');
  assert.equal(t.active()[1].monday,'2.0');
});

test('zeroed ledger, invalid rows and ordinary Excel stay distinct', () => {
  const t=setup();
  assert.equal(t.api.buildPlan(ledger({}, {amend:'Transfer Out'})).mode,'empty');
  assert.throws(()=>t.api.buildPlan(ledger({}, {date:'待补'})),/第 3 行交易日期/);
  assert.throws(()=>t.api.buildPlan(ledger({date:'2026-02-30'})),/日期/);
  assert.throws(()=>t.api.buildPlan(ledger({hours:'7:30'})),/工时/);
  const ordinary = t.api.buildPlan('01\tC\t90000001\t0001\tMonthly review\tCHN\tCHANGSHA\t\t\t8\t8\t8\t8\t8');
  assert.equal(ordinary.mode,'legacy');
  assert.equal(ordinary.entries[0].hoursByDay.monday,8);
});

test('validate an existing destination before touching either balance', async () => {
  const t = setup([item(),item({ engCode:C, monday:'1.0' })]);
  const plan = t.api.buildPlan(ledger({hours:2}));
  plan.weeks[0].items[0].override = { engCode:C };
  const original = t.data.tableData;
  await assert.rejects(t.apply(plan), /0001/);
  assert.equal(t.data.tableData,original);
  assert.deepEqual(t.active().map(r=>r.monday),['8.0','1.0']);
  assert.throws(() => t.api.undo(),/可撤销/);
});

test('a missing source cannot overwrite a populated destination; different operations on one cell stop the week', async () => {
  const t = setup([item({ engCode:B, monday:'6.0' })]);
  const plan = t.api.buildPlan(ledger({hours:2}));
  plan.weeks[0].items[0].override = { engCode:B };
  assert.ok((await t.apply(plan)).blocked);
  assert.equal(t.active()[0].monday,'6.0');
  t.data.tableData.push(item());
  const mixed = t.api.buildPlan(ledger({hours:2},{hours:3,engCode:B}));
  mixed.weeks[0].items[0].override = { engCode:B };
  assert.ok((await t.apply(mixed)).blocked);
  assert.deepEqual(t.active().map(r=>r.monday),['6.0','8.0']);
});

test('explicit new or skipped choices, expired candidate and negative-only absence stay distinct', async () => {
  const t = setup([item({description:'甲'}),item({description:'乙'})]);
  const plan = t.api.buildPlan(ledger({description:'丙',hours:2}));
  const target = plan.weeks[0].items[0];
  const preview = await t.preview(plan);
  target.match = {direct:preview.conflicts[0].candidates[1].key};
  t.data.tableData[1].monday='4.0';
  const stale = await t.apply(plan);
  assert.ok(stale.blocked && stale.conflicts[0].expired);
  target.match = {skip:true};
  const skipped = await t.apply(plan);
  assert.ok(skipped.noop && skipped.skipped.length === 1);
  target.match = {direct:'new'};
  assert.equal((await t.apply(plan)).added,1);
  assert.equal(t.active()[2].description,'丙');
  assert.ok((await t.apply(plan)).noop);
});

test('reconfirmation is required for another activity, day, location or type even at the same total', async () => {
  const t = setup([]);
  const sig = (await t.preview(t.api.buildPlan(ledger({})))).signature;
  for (const update of [{date:'2026-12-15'},{activity:'0002'},{engCode:B},{type:'N'},{timeType:'03'},{loc2:'SHANGHAI'},{description:'其他'}]) {
    const d = await t.preview(t.api.buildPlan(ledger(update)),{confirm:sig});
    assert.ok(d.needConfirm);
    assert.notEqual(sig,d.signature);
  }
  assert.equal(t.active().length,0);
});

test('headerless descriptions, numeric dates, XLSX totals and week mismatch', () => {
  const t=setup();
  for(const desc of ['Hours','Activity','Monthly review','Project']) {
    const entries=t.api.buildPlan('01\tC\t90000001\t0001\t'+desc+'\tCHN\tCHANGSHA\t\t\t8\t8\t8\t8\t8').entries;
    assert.equal(entries.length,1);
    assert.equal(entries[0].description,desc);
  }
  const weekly='EngCode\tActivity\tDescription\tSat\tSun\tMon\tTue\tWed\tThu\tFri\tHours\n90000001\t0001\t底稿\t\t\t8\t8\t8\t8\t8\t40';
  assert.equal(t.api.buildPlan(weekly).entries[0].hoursByDay.friday,8);
  const excelDate=String(Date.parse(monday)/86400000+25569);
  assert.equal(t.api.buildPlan(ledger({date:excelDate})).weeks[0].items[0].netByDay.monday,8);
  assert.throws(()=>t.api.buildPlan(ledger({week:'2026-12-11'})),/不一致/);
  assert.throws(()=>t.api.buildPlan(ledger({hours:'0.25'})),/一位小数/);
});


test('in a fresh tab a visible transfer credit needs explicit confirmation of the debit', async () => {
  const t = setup([item({ monday:'6.0' }),item({engCode:B,monday:'2.0'})]);
  const plan = t.api.buildPlan(ledger({ hours:2,amend:'Transfer Out' }, {engCode:B,hours:2,amend:'Transfer In'}));
  const result = await t.apply(plan);
  assert.ok(result.blocked && result.conflicts[0].confirmDebit);
  assert.equal(t.active()[0].monday,'6.0');
  plan.weeks[0].items[0].match = {skip:true};
  assert.ok((await t.apply(plan)).noop);
  assert.equal(t.active()[0].monday,'6.0');
});

test('undo cannot overwrite a later manual TIM edit', async () => {
  const t=setup();
  await t.apply(t.api.buildPlan(ledger({hours:6})));
  t.data.tableData[0].tuesday='3.0';
  assert.throws(()=>t.api.undo(),/其他修改/);
  assert.equal(t.active()[0].tuesday,'3.0');
});
