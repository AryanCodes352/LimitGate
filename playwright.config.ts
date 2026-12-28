import { defineConfig } from '@playwright/test';
import { existsSync } from 'node:fs';
const chrome='C:/Program Files/Google/Chrome/Application/chrome.exe';
const edge='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const browser=existsSync(chrome)?chrome:existsSync(edge)?edge:undefined;
export default defineConfig({
  testDir:'tests/browser',workers:1,timeout:30000,reporter:'list',
  use:{baseURL:'http://127.0.0.1:4176',headless:true,launchOptions:{chromiumSandbox:true,...(browser?{executablePath:browser}:{})}},
  webServer:{command:'npm run dev --workspace @limitgate/dashboard -- --port 4176',url:'http://127.0.0.1:4176',reuseExistingServer:false,timeout:30000}
});
