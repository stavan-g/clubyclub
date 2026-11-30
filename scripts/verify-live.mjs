// Read-only deployment verification. No accounts, emails or synthetic production data.
import fs from 'node:fs/promises';
import { deploymentFromConfig } from './deploy-apps-script.mjs';
const endpoint=deploymentFromConfig(await fs.readFile(new URL('../config.js',import.meta.url),'utf8')).endpoint;
const site='https://stavan-g.github.io/clubyclub/';
const target=process.argv[2] || 'backend';
let last;
for(let attempt=0;attempt<6;attempt++){
  try {
    const start=performance.now();
    if(target==='backend'){
      const response=await fetch(endpoint+'?check='+Date.now(),{signal:AbortSignal.timeout(30000)});
      const health=await response.json();if(!health.ok || health.workspace_version!==3)throw new Error('Backend v3 capability is not live yet.');
      const roles=await fetch(endpoint+'?action=roles_list',{signal:AbortSignal.timeout(30000)}).then(r=>r.json());
      if(!roles.ok || !Array.isArray(roles.roles))throw new Error('Public role feed verification failed.');
      console.log('Verified live backend v3 and public role response in '+Math.round(performance.now()-start)+' ms.');
    }else{
      const revision=await fetch(site+'revision.txt?check='+Date.now(),{signal:AbortSignal.timeout(30000),cache:'no-store'}).then(r=>r.text());
      if(revision.trim()!==process.env.EXPECTED_REVISION)throw new Error('Expected frontend revision is not live yet.');
      console.log('Verified exact published frontend revision.');
    }
    process.exit(0);
  }catch(error){last=error;if(attempt<5)await new Promise(resolve=>setTimeout(resolve,10000));}
}
console.error(last.message);process.exit(1);
