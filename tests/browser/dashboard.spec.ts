import { test, expect } from '@playwright/test';
const tenant='test-tenant',client='test-client',endpoint='test-endpoint';
const metrics={requests:100,statuses:{200:90,429:10},counters:{quota_rejected:10,redis_outages:0},latency:{meanMs:4,p50UpperMs:5,p95UpperMs:10,p99UpperMs:25,histogram:{upperBoundsMs:[5,10,25,null],counts:[90,5,5,0]}},process:{uptimeSeconds:100,rssBytes:10000000,heapUsedBytes:5000000,cpuUsageMicros:{user:100,system:100}},recentEvents:[],resilience:{redisDecisionState:'normal',fallbackEntries:0},upstream:{global:{active:0,limit:64},upstreams:[{origin:'http://127.0.0.1:4101',active:0,limit:16,state:'CLOSED',retryAfterMs:0}]}};
test.beforeEach(async({page})=>{
  const tenants=[{id:tenant,name:'Browser fixture',createdAt:'2026-12-28T00:00:00Z',_count:{clients:1,endpoints:1,policies:1}}];
  await page.route('**/health/ready',r=>r.fulfill({json:{status:'ready',postgres:'up',redis:'up',instanceMode:'hosted-embedded'}}));
  await page.route('**/admin/**',async r=>{
    const req=r.request(),path=new URL(req.url()).pathname;
    if(req.headers().authorization!=='Bearer browser-test-operator'){await r.fulfill({status:401,json:{error:'ADMIN_UNAUTHORIZED'}});return;}
    if(req.method()!=='GET'){await r.fulfill({status:201,json:path.endsWith('/keys')?{apiKey:'fixture-test-only-key'}:{id:'new-test-id'}});return;}
    const body=path==='/admin/metrics'?metrics:path==='/admin/tenants'?tenants:path.endsWith('/audit')?[{id:'audit',actorId:'operator',action:'TENANT_CREATED',targetId:tenant,createdAt:'2026-12-28T00:00:00Z',details:{}}]:path.endsWith('/keys')?[]:{...tenants[0],clients:[{id:client,name:'Browser client'}],endpoints:[{id:endpoint,method:'GET',path:'/products',cost:1,upstream:{baseUrl:'http://127.0.0.1:4101',enabled:true}}],policies:[{id:'p',scope:'TENANT',clientId:null,endpointId:null,activeVersion:1,active:{algorithm:'TOKEN_BUCKET',capacity:10,refillMilliPerSecond:1000,windowMs:null,shadow:false,failureMode:'CLOSED'}}]};
    await r.fulfill({json:body});
  });
});
async function login(page:import('@playwright/test').Page){await page.goto('/');await page.getByLabel('Operator token').fill('browser-test-operator');await page.getByRole('button',{name:'Connect',exact:true}).click();await expect(page.getByRole('button',{name:'Disconnect'})).toBeVisible();}
test('shows no fabricated measurements before connection; renders API fixture metrics after login',async({page})=>{
  await page.goto('/');await expect(page.getByText('Hosted demo · single-instance Redis (ephemeral)',{exact:true})).toBeVisible();await expect(page.getByText('Waiting for consecutive live snapshots.')).toBeVisible();await expect(page.getByText('No measured latency samples.')).toBeVisible();
  await login(page);await expect(page.getByText('100',{exact:true}).first()).toBeVisible();await expect(page.getByText('CLOSED',{exact:true})).toBeVisible();await expect(page.getByRole('heading',{name:'Gateway overview'})).toBeVisible();
  await page.getByRole('button',{name:'Disconnect'}).click();await expect(page.getByRole('button',{name:'Connect',exact:true})).toBeVisible();expect(await page.evaluate(()=>({local:localStorage.length,session:sessionStorage.length}))).toEqual({local:0,session:0});
});
test('selects tenant and publishes optimistic policy version',async({page})=>{
  await login(page);await page.getByRole('button',{name:'Policies'}).click();await page.getByLabel('Tenant',{exact:true}).selectOption(tenant);await expect(page.getByRole('heading',{name:'Policy editor'})).toBeVisible();await expect(page.getByRole('combobox',{name:'Policy',exact:true})).toBeVisible();await page.getByRole('combobox',{name:'Policy',exact:true}).selectOption('p');await page.getByLabel('Capacity',{exact:true}).fill('15');
  const pending=page.waitForRequest(r=>r.method()==='PUT'&&r.url().endsWith('/policies/p'));await page.getByRole('button',{name:'Publish next version'}).click();expect((await pending).postDataJSON()).toMatchObject({expectedVersion:1,capacity:15});await expect(page.getByText('Change saved.')).toBeVisible();
});
test('issues a one-time key then dismisses and checks audit history',async({page})=>{
  await login(page);await page.getByRole('button',{name:'API keys'}).click();await page.getByLabel('Tenant',{exact:true}).selectOption(tenant);await page.getByLabel('Client',{exact:true}).selectOption(client);await page.getByRole('button',{name:'Issue key'}).click();await expect(page.getByText('fixture-test-only-key')).toBeVisible();await page.getByRole('button',{name:'Dismiss'}).click();await expect(page.getByText('fixture-test-only-key')).toHaveCount(0);await page.getByRole('button',{name:'Audit log'}).click();await expect(page.getByText('Tenant created')).toBeVisible();
});
test('simulator distinguishes hypothetical comparison from live request',async({page})=>{
  await login(page);await page.getByRole('button',{name:'Simulator'}).click();await expect(page.getByRole('heading',{name:'Algorithm comparison · hypothetical'})).toBeVisible();await page.getByLabel('Tenant',{exact:true}).selectOption(tenant);await page.getByLabel('Registered read-only endpoint').selectOption(endpoint);await page.getByLabel('Client API key').fill('fixture-client-key');await page.route('**/api/products',r=>r.fulfill({status:429,headers:{'retry-after':'1','x-ratelimit-source':'redis'},json:{error:'RATE_LIMIT_EXCEEDED'}}));await page.getByRole('button',{name:'Send request'}).click();await expect(page.locator('pre')).toContainText('"status": 429');
});
test('mobile layout fits the viewport and shows unavailable dependencies',async({page})=>{
  await page.setViewportSize({width:390,height:844});await page.route('**/health/ready',r=>r.fulfill({status:503,json:{status:'not_ready',postgres:'down',redis:'down'}}));await page.goto('/');await expect(page.getByText('Dependencies unavailable',{exact:true})).toBeHidden();await expect(page.getByText('down',{exact:true}).first()).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('deployment label follows runtime mode and never guesses when absent',async({page})=>{
  for(const [mode,label] of [['local','Local development instance'],['hosted-remote','Hosted demo · remote Redis'],[undefined,'Instance mode unavailable']] as const){
    await page.route('**/health/ready',r=>r.fulfill({json:{status:'ready',postgres:'up',redis:'up',instanceMode:mode}}));
    await page.goto('/');await expect(page.getByText(label,{exact:true})).toBeVisible();
  }
});
