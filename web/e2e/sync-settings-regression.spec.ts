import { selectOption } from "./select-option";
import { test, expect, cell, chartOf, type Scenario, pollSaved } from './harness';
import type { Page } from '@playwright/test';
import type { Drawing } from '../src/api/generated/Drawing';
import { settledMirror } from "./drawing-probe";

const drawings = async (scenario: Scenario): Promise<Drawing[]> => scenario.documents.drawings("IDX:001");
async function selectLine(page: Page) {
  const box = await chartOf(cell(page)).boundingBox();
  const [line] = await settledMirror(page);
  const point = line?.points.find((p) => p !== null && p !== undefined && box !== null && p.x > 0 && p.x < box.width * 0.9) ?? line?.points[0];
  if (box === null || point === undefined || point === null) throw new Error("Expected the drawn line");
  await page.mouse.click(box.x + (point.x > 0 && point.x < box.width * 0.9 ? point.x : box.width * 0.5), box.y + point.y);
  await expect.poll(async () => (await settledMirror(page))[0]?.selected).toBe(true);
}

async function mirror(page: Page) {
  return JSON.parse(await chartOf(cell(page)).locator('.drawing-mirror').getAttribute('data-drawings') ?? '[]');
}
async function open(page: Page) {
  await page.goto('/chart');
  await expect(chartOf(cell(page))).toHaveAttribute('data-bar-count', /^[1-9]\d*$/);
}
async function draw(page: Page) {
  const r = (await chartOf(cell(page)).boundingBox())!;
  await cell(page).focus(); await page.keyboard.press('H');
  await page.mouse.click(r.x+r.width*.75,r.y+r.height*.4);
}

test('first slow GET must retain preexisting drawings after creation', async ({page,scenario}, info) => {
  await open(page); await draw(page);
  await pollSaved(async () => (await drawings(scenario)).length).toBe(1);
  const existing=(await drawings(scenario))[0]!;
  let release!:()=>void; const gate=new Promise<void>(resolve=>release=resolve);
  let started=false;
  await page.route('**/api/drawings?**',async route=>{
    started=true;
    const response=await scenario.respond(route.request());
    await gate;
    await route.fulfill({ status: response.status ?? 200, json: response.body, headers: response.headers }).catch(()=>{});
  });
  await page.reload();
  await expect(chartOf(cell(page))).toHaveAttribute('data-bar-count',/^[1-9]\d*$/);
  await pollSaved(()=>started).toBe(true);
  await draw(page);
  await pollSaved(async ()=>(await drawings(scenario)).length).toBe(2);
  release();
  await expect.poll(async ()=>(await mirror(page)).length).toBe(2);
  console.log('SLOW_GET',JSON.stringify({existing:existing.id,server:(await drawings(scenario)).map(d=>d.id),visible:await mirror(page)}));
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") await page.screenshot({path:info.outputPath('slow-get.png')});
  expect((await mirror(page)).map((d:{id:string})=>d.id)).toContain(existing.id);
});

test('server accepted extreme timestamp must not blank settings', async ({page,scenario}, info)=>{
  await open(page); await draw(page);
  await pollSaved(async ()=>(await drawings(scenario)).length).toBe(1);
  const d=(await drawings(scenario))[0]!;
  const body={...d,points:[{...d.points[0]!,t:9007199254740991}],revision:d.revision+100};
  scenario.documents.saveDrawing(body);

  await page.reload(); await expect.poll(async ()=>(await mirror(page)).length).toBe(1);
  await selectLine(page);
  await page.getByRole('button',{name:'드로잉 세부 설정',exact:true}).click();
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.getByRole('tab',{name:'좌표',exact:true}).click();
  await expect(page.getByRole('spinbutton',{name:'가격',exact:true})).toBeVisible();
  await expect(page.getByLabel('시각',{exact:true})).toHaveCount(0);
  console.log('EXTREME_TIME',JSON.stringify({errors,body:await page.locator('body').innerText()}));
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") await page.screenshot({path:info.outputPath('extreme-time.png')});
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('spinbutton',{name:'가격',exact:true}).fill('5500');
  await page.getByRole('button',{name:'세부 설정 닫기',exact:true}).click();
  await pollSaved(async ()=>(await drawings(scenario))[0]?.points[0]?.price).toBe(5500);
  expect((await drawings(scenario))[0]?.points[0]?.t).toBe(9007199254740991);
  expect(errors).toEqual([]);
});

test('late PUT response must not allow undo to delete newer other-tab work', async ({page,scenario},info)=>{
  await open(page);
  let release!:()=>void; const gate=new Promise<void>(r=>release=r);
  let accepted!:()=>void; const putAccepted=new Promise<void>(r=>accepted=r);
  await page.route('**/api/drawings/*',async route=>{
    if(route.request().method()!=='PUT') return route.fallback();
    const response=await scenario.respond(route.request()); accepted(); await gate; await route.fulfill({ status: response.status ?? 200, json: response.body, headers: response.headers });
  });
  await draw(page); await putAccepted;
  const initial=(await drawings(scenario))[0]!;
  const other=await page.context().newPage();
  await other.goto("/chart"); await expect.poll(async ()=>(await mirror(other)).length).toBe(1);
  await selectLine(other);
  await selectOption(other.getByRole('toolbar',{name:'드로잉 스타일'}).getByLabel('선 굵기'), '4');
  await pollSaved(async ()=>(await drawings(scenario))[0]?.style).toMatchObject({line:{width:4}});
  const remote=(await drawings(scenario))[0]!;
  await page.bringToFront();
  const loaded=page.waitForResponse(r=>r.url().includes('/api/drawings?')&&r.request().method()==='GET');
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await (await loaded).finished();
  await page.evaluate(()=>new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
  release();
  await expect.poll(()=>page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('vv.unsaved.drawing.')).length)).toBe(0);
  await cell(page).focus(); await page.keyboard.press('Control+z');
  await expect.soft(page.getByText('다른 곳에서 바뀐 드로잉이라 되돌리지 않았습니다')).toBeVisible();
  expect((await drawings(scenario)).find(d=>d.id===initial.id)?.style).toMatchObject({line:{width:4}});
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") await page.screenshot({path:info.outputPath('late-ack-loss.png')});
  console.log('BROWSER_LATE_ACK',JSON.stringify({initialRevision:initial.revision,newerRevision:remote.revision,newerStyle:remote.style,afterUndo:await drawings(scenario)}));
  expect((await drawings(scenario)).map(d=>d.id)).toContain(initial.id);
});

test('visible extreme timestamp has a safe numeric editor and preserves unrelated edits', async ({page,scenario}) => {
  await open(page); await draw(page);
  await pollSaved(async ()=>(await drawings(scenario)).length).toBe(1);
  const d=(await drawings(scenario))[0]!;
  const point=d.points[0]!;
  scenario.documents.saveDrawing({...d,tool:'trendline',points:[{...point,t:Number.MAX_SAFE_INTEGER},{...point,t:point.t+86400}],revision:d.revision+100});

  await page.reload(); await expect.poll(async ()=>(await mirror(page)).length).toBe(1);
  await selectLine(page);
  await page.getByRole('button',{name:'드로잉 세부 설정',exact:true}).click();
  await page.getByRole('tab',{name:'좌표',exact:true}).click();
  const seconds=page.getByRole('textbox',{name:'시작 시각 (Unix 초)'});
  await expect(seconds).toHaveValue(String(Number.MAX_SAFE_INTEGER));
  await seconds.fill('9007199254740992');
  await expect(seconds).toHaveValue(String(Number.MAX_SAFE_INTEGER));
  await page.getByRole('spinbutton',{name:'시작 가격'}).fill('5600');
  await page.getByRole('button',{name:'세부 설정 닫기',exact:true}).click();
  await pollSaved(async ()=>(await drawings(scenario))[0]?.points[0]?.price).toBe(5600);
  expect((await drawings(scenario))[0]?.points[0]?.t).toBe(Number.MAX_SAFE_INTEGER);
});
