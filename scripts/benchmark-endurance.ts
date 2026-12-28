import {spawnSync} from 'node:child_process';
const run=spawnSync(process.execPath,['node_modules/tsx/dist/cli.mjs','scripts/benchmark.ts','endurance'],{stdio:'inherit',windowsHide:true,env:{...process.env,LG_RATE:'100',LG_SECONDS:'60'}});
process.exitCode=run.status??1;
