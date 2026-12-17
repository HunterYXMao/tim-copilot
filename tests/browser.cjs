// Optional integration checks: node tests/browser.cjs (requires Playwright and Edge).
// The local fixture blocks all external requests, replaces XHR and has no clipboard.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { join } = require('node:path');
const fixture = pathToFileURL(join(__dirname, '../review/timesheet/replay.html')).href;
const bundle = join(__dirname, '../assets/timesheet-copilot.v1.1.js');
const tests = [];
const scenario = (name, key, test) => tests.push({name, key, test});
const panelId = '#bom-smart-fill-panel';

scenario('周表填入、编辑、核对、查重和撤销', 'daily', async ({page, panel, primary, read, wait, pasteFirst}) => {
  await pasteFirst();
  assert.equal(await panel.locator('thead th').count(), 9);
  assert.equal(await panel.locator('tfoot td').last().innerText(), '40');
  await primary.click();
  await wait(() => total() === 40 && panel('.status-badge').innerText === '待保存');
  await panel.locator('[data-view="rows"]').click();
  await panel.locator('#cp-row-0-monday').fill('4');
  assert.equal(await panel.locator('.totals .value').innerText(), '38');
  assert.match(await primary.innerText(), /应用 1 行修改/);
  await primary.click();
  await wait(() => total() === 38);
  assert.deepEqual(await read(() => [model.tableData.length, active()[0].rowTotal, model.topData.at(-1).total]), [2,'28.0','38.0']);
  // Equal total but a different day must never be accepted as saved.
  await read(() => {
    saved = structuredClone(model.tableData);
    [saved[0].monday, saved[0].tuesday] = [saved[0].tuesday, saved[0].monday];
  });
  await primary.click();
  await wait(() => stat().includes('尚未读到'));
  assert.equal(await panel.locator('.status-badge').innerText(), '待保存');
  await read(() => { saved = structuredClone(model.tableData).reverse(); });
  await primary.click();
  await wait(() => panel('.status-badge').innerText === '已核对');
  await read(() => paste(daily.replace('\t6\t6', '\t4\t6')));
  assert.match(await panel.innerText(), /重复.*38.*76/);
  await primary.click();
  assert.equal(await read(() => total()), 38);
  await panel.locator('[data-action=undo]:visible').click();
  await wait(() => total() === 40);
});

scenario('无效目标可改回有效活动，失败不清空原行', 'reject', async ({panel, primary, read, wait, pasteFirst}) => {
  await pasteFirst();
  await panel.locator('[data-target-action=edit]').click();
  await panel.locator('[data-target-field=engCode]').selectOption('90000003');
  await wait(() => stat().includes('0001'));
  assert.equal(await primary.isDisabled(), true);
  assert.equal(await read(() => pristine()), true);
  await panel.locator('[data-target-field=activity]').selectOption('0002');
  await primary.click();
  await primary.click();
  await wait(() => hours(C) === 8);
  assert.equal(await read(() => active()[0].activity), '0002');
  await panel.locator('[data-action=undo]:visible').click();
  assert.equal(await read(() => pristine()), true);
});

scenario('歧义暂停后明确选第二行，保存并重载', 'ambiguous', async ({page, panel, primary, read, wait, pasteFirst}) => {
  await pasteFirst();
  await read(() => historyBox());
  await panel.locator('[data-autorun=start]').click();
  await wait(() => stat().includes('暂停'));
  assert.equal(await read(() => total()), 12);
  assert.equal(await panel.locator('[data-conflict]:checked').count(), 0);
  await panel.locator('[data-conflict][value="1"]').click();
  assert.equal(await panel.locator('.totals .value').innerText(), '10');
  await primary.click();
  await primary.click();
  await wait(() => total() === 10);
  assert.deepEqual(await read(() => active().map(r => [r.description, r.monday])), [['底稿甲','8.0'],['底稿丙','2.0']]);
  await read(() => { saved = structuredClone(model.tableData); });
  await primary.click();
  await wait(() => panel('.wizard-chip.saved')?.textContent.includes('已保存'));
  await page.addScriptTag({path:bundle});
  await wait(() => panel('.wizard-pre')?.textContent.includes('已保存'));
  assert.equal(await panel.count(), 1);
  assert.equal(await read(() => total()), 10);
});

scenario('沿用常规工时，选择加班，按本周小时填写', 'daily', async ({panel, primary, read, wait}) => {
  await read(() => {
    model.upTimesheetId=11;
    saved=[makeRow({monday:'6.0'}),makeRow({timeType:'03',engCode:B,monday:'2.0',overtimeApproverEm:'上周审批'})];
  });
  await panel.locator('[data-action=rollforward]').click();
  await wait(() => panel('[data-copy-index]'));
  assert.equal(await panel.locator('[data-copy-index]:checked').count(), 1);
  assert.equal(await panel.locator('.totals .value').innerText(), '6');
  await panel.locator('[data-copy-index="1"]').check();
  assert.equal(await panel.locator('.totals .value').innerText(), '8');
  await panel.locator('[data-copy-hours]').uncheck();
  await panel.locator('#cp-copy-0-monday').fill('3.5');
  await panel.locator('#cp-copy-1-monday').fill('1');
  assert.match(await primary.innerText(), /4.5 小时/);
  await primary.click();
  await wait(() => total() === 4.5);
  assert.match(await panel.innerText(), /审批人/);
  assert.equal(await read(() => active()[1].overtimeApproverEm), null);
  assert.equal(await read(() => saved[1].overtimeApproverEm), '上周审批');
});

scenario('批量部分转出，保留校验状态且不二次扣减', 'transfer', async ({page, panel, primary, read, wait, pasteFirst}) => {
  await pasteFirst();
  await read(() => historyBox());
  await panel.locator('[data-autorun=start]').click();
  await wait(() => hours(A) === 6 && hours(B) === 2);
  await panel.locator('[data-action=histHome]').click();
  assert.match(await panel.locator('.status').innerText(), /先在 TIM 保存/);
  await read(() => {saved=structuredClone(model.tableData);});
  await primary.click();
  await wait(() => panel('.wizard-chip.saved')?.textContent.includes('已保存'));
  await page.addScriptTag({path:bundle});
  await wait(() => panel('.wizard-pre')?.textContent.includes('已保存'));
  await read(() => paste(inputs[0]));
  await wait(() => !panel('.wizard-pre')?.textContent.includes('核对中'));
  assert.deepEqual(await read(() => [hours(A),hours(B)]),[6,2]);
  assert.doesNotMatch(await primary.innerText(), /应用本周/);
});

scenario('折叠恢复、双栏退出和两个笔记本尺寸', 'daily', async ({page, panel, read, wait, pasteFirst}) => {
  await pasteFirst();
  for (const [width,height] of [[1366,768],[1093,614]]) {
    await page.setViewportSize({width,height});
    await wait(() => panel('.sheet') && document.querySelector('#bom-smart-fill-panel').getBoundingClientRect().bottom <= innerHeight);
    const layout = await read(() => {
      const area=panel('.main-col'), table=panel('.sheet'), button=panel('.fill-button');
      area.scrollTop=area.scrollHeight;
      return [area.scrollWidth <= area.clientWidth,table.scrollWidth <= table.clientWidth + 2,
        panel('.poc-check').getBoundingClientRect().bottom <= button.getBoundingClientRect().top,
        panel('.bottom').getBoundingClientRect().bottom <= innerHeight];
    });
    assert.deepEqual(layout, [true,true,true,true]);
  }
  await panel.locator('[aria-label=更多]').click();
  await panel.locator('[data-menu-action=history]').click();
  assert.equal((await panel.boundingBox()).width,900);
  await panel.locator('[data-action=history]').click();
  assert.equal((await panel.boundingBox()).width,520);
  await panel.locator('[data-action=fold]').click();
  assert.ok((await panel.boundingBox()).width < 185);
  await page.addScriptTag({path:bundle});
  assert.equal(await panel.locator('.reopen').isVisible(),true);
  await panel.locator('.reopen').click();
  await wait(() => panel('.sheet'));
  assert.equal((await panel.boundingBox()).width,520);
});

scenario('无粘贴时修正 TIM 报错，拦截无效活动与小时', 'cold', async ({panel, primary, read, wait}) => {
  await read(() => window.__bomSmartFill.simulateSystemError('项目 90000001 活动无效'));
  await wait(() => panel('.row-error'));
  await panel.locator('#cp-row-0-engCode').selectOption('90000003');
  await wait(() => stat().includes('0001'));
  assert.equal(await primary.isDisabled(),true);
  await panel.locator('#cp-row-0-activity').selectOption('0002');
  await panel.locator('#cp-row-0-monday').fill('7:30');
  assert.equal(await primary.isDisabled(),true);
  assert.equal(await read(() => pristine()),true);
  await panel.locator('#cp-row-0-monday').fill('7.5');
  await primary.click();
  await wait(() => hours(C) === 7.5);
  assert.equal(await read(() => active()[0].rowTotal),'7.5');
});

scenario('同一周的旧接口响应晚到，不能覆盖新计划和字段结果', 'stale', async ({panel, read, wait, pasteFirst}) => {
  await pasteFirst();
  await read(() => {
    const original=MockRequest.prototype.send;
    MockRequest.prototype.send=function (...args) {
      if(this.url.pathname.endsWith('/get-info') && !window.firstRead) {
        window.firstRead=true;
        window.releasePrevious=()=>original.apply(this,args);
        return;
      }
      original.apply(this,args);
    };
  });
  await panel.locator('[aria-label="更多"]').click();
  await panel.locator('[data-menu-action=history]').click();
  await wait(()=>!!window.firstRead);
  await read(()=>paste(inputs[1]));
  await wait(()=>panel('.wizard-pre')?.textContent.includes('新增 1 行'));
  await read(()=>window.releasePrevious());
  await wait(()=>reads===2);
  await read(()=>sleep(100));
  assert.equal(await panel.locator('.wizard-chip.saved').count(),0);
  assert.match(await panel.locator('.wizard-pre').innerText(),/新增 1 行/);
  await panel.locator('[data-target-action=edit]').click();
  await panel.locator('[data-target-field=timeType]').selectOption('03');
  await wait(()=>reads>=3 && !panel('.wizard-pre')?.textContent.includes('核对中'));
  assert.equal(await panel.locator('.wizard-chip.saved').count(),0);
});

scenario('待保存时刷新，旧草稿消失后可明确返回预览', 'transfer', async ({page, panel, primary, read, wait, pasteFirst}) => {
  await pasteFirst();
  await primary.click(); await primary.click();
  await wait(()=>hours(A)===6);
  await read(()=>{model.tableData=structuredClone(saved);});
  await page.addScriptTag({path:bundle});
  await wait(()=>panel('.status-badge').innerText==='待核对');
  assert.equal(await read(()=>hours(A)),8);
  page.once('dialog',dialog=>dialog.accept());
  await panel.locator('[data-action=abandonProof]').click();
  await wait(()=>panel('.fill-button').innerText.includes('应用本周'));
  await primary.click(); await primary.click();
  await wait(()=>hours(A)===6);
  assert.equal(await read(()=>hours(B)),2);
});

scenario('历史周连续跳转，只有手动保存并读回通过后才会进入下一周', 'daily', async ({page, panel, primary, read, wait}) => {
  // Route both pages to the offline mock. Only the synthetic test sheets share
  // sessionStorage. The application bundle and its navigation code stay unchanged.
  const html=require('node:fs').readFileSync(join(__dirname,'../review/timesheet/replay.html'),'utf8')
    .replace(/\r\n/g,'\n')
    .replace("Object.defineProperty(window,'sessionStorage',{value:mockStorage()});","")
    .replace("send(){\n  const path=", "send(body){\n  const path=")
    .replace('itemList:structuredClone(saved)','itemList:JSON.parse(sessionStorage.getItem("mock-"+JSON.parse(body).timesheetId)||"[]")')
    .replace('<script src="../../assets/timesheet-copilot.v1.1.js"></script>',`<script>
      const activeId = Number(new URL(location.href).searchParams.get('timesheetId') || 18);
      model.timesheetId = activeId;
      model.timesheetHeader = '2026-12-' + activeId;
      model.tableData = JSON.parse(sessionStorage.getItem('mock-'+activeId)||'[]');
      model.weekPage.total = [{id:18,weekEndStr:"December 18 2026"},{id:11,weekEndStr:"December 11 2026"}];
    </script><script src="/assets/timesheet-copilot.v1.1.js"></script>`);
  await page.route('https://mock.invalid/**',route => {
    if(route.request().url().includes('/assets/')) return route.fulfill({path:bundle,contentType:'text/javascript'});
    return route.fulfill({body:html,contentType:'text/html'});
  });
  await page.goto('https://mock.invalid/timesheet/current-timesheet?case=daily');
  await read(()=>paste(wide(dated(6,A,'2026-12-07','Original','资料核对','2026-12-11'),dated(8,B))));
  await wait(()=>document.querySelectorAll('.wizard-chip').length===2 && !panel('.queue').textContent.includes('核对中'));
  await panel.locator('[data-autorun=start]').click();
  await page.waitForURL('**/settimesheet?timesheetId=11');
  await wait(()=>hours(A)===6 && panel('.status-badge').innerText==='待保存');
  await primary.click();
  await wait(()=>stat().includes('尚未读到'));
  assert.equal(await read(()=>model.timesheetId),11);
  await read(()=>sessionStorage.setItem('mock-11',JSON.stringify(model.tableData)));
  await primary.click();
  await page.waitForURL('**/settimesheet?timesheetId=18');
  await wait(()=>hours(B)===8 && panel('.status-badge').innerText==='待保存');
  assert.equal(await panel.locator('.wizard-chip.saved').count(),1);
  await read(()=>sessionStorage.setItem('mock-18',JSON.stringify(model.tableData)));
  await primary.click();
  await wait(()=>document.querySelectorAll('.wizard-chip.saved').length===2);
  assert.equal(await panel.locator('[data-autorun=stop]').count(),0);
  assert.equal(await read(()=>JSON.parse(sessionStorage.getItem('mock-11'))[0].monday),'6.0');
});


async function run() {
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'msedge',headless:true});
  const failures = [];
  try {
    const queue = tests.filter(t => !process.argv[2] || t.name.includes(process.argv[2]));
    await Promise.all(Array.from({length:Math.min(3,queue.length)}, async () => {
      let task;
      while ((task=queue.shift())) {
        const page = await browser.newPage({viewport:{width:1366,height:768},locale:'zh-CN',timezoneId:'Asia/Shanghai'});
        const errors = [];
        page.on('pageerror', err => errors.push(err.message));
        page.on('console', msg => {if(msg.type() === 'error') errors.push(msg.text().slice(0,250));});
        page.setDefaultTimeout(4500);
        try {
          await page.goto(fixture+'?case='+task.key);
          const panel=page.locator(panelId);
          const read=(fn)=>page.evaluate(fn);
          const wait=(fn)=>page.waitForFunction(fn);
          await task.test({page,panel,primary:panel.locator('.fill-button'),read,wait,pasteFirst:()=>read(()=>paste(inputs[0]))});
          assert.deepEqual(errors, []);
          console.log('PASS',task.name);
        } catch (err) {
          console.error('FAIL',task.name,err.stack.slice(0,1000),errors,await page.evaluate(()=>stat()).catch(()=>null));
          failures.push(task.name);
        } finally { await page.close(); }
      }
    }));
  } finally { await browser.close(); }
  if (failures.length) process.exitCode=1;
}
run().catch(err => {console.error(err);process.exitCode=1;});
