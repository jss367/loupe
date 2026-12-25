// Synthetic DOM regression; does not replace browser/layout QA.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {JSDOM} = require('jsdom');
const {mkdtempSync, writeFileSync, readFileSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join, resolve} = require('node:path');
const {execFileSync} = require('node:child_process');

test('comparison options track the selected component and reset incompatible baselines', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gepa-components-'));
  let dom;
  try {
    const runs = [
      {id:'multi', candidates:[{id:0,score:.1,text:{monitor:'first',editor:'edit first'}},
                              {id:1,score:.8,text:{monitor:'second',editor:'edit second'},parents:[0]}]},
      {id:'monitor-only', candidates:[{id:0,score:.4,text:{monitor:'external monitor'}}]},
      {id:'editor-only', candidates:[{id:0,score:.3,text:{editor:'external editor'}}]},
    ];
    const paths = runs.map(r => {
      const p = join(dir,r.id+'.json'); writeFileSync(p,JSON.stringify(r)); return p;
    });
    const output = join(dir,'page.html');
    execFileSync(process.env.PYTHON || 'python3',[resolve('export_gepa.py'),...paths,'-o',output]);
    dom = new JSDOM(readFileSync(output,'utf8'),{runScripts:'dangerously'});
    const doc = dom.window.document, base = doc.querySelector('#v-base'), comp = doc.querySelector('#v-comp');
    const values = () => [...base.options].map(o=>o.value);
    const monitor = JSON.stringify(['monitor-only',0]), editor = JSON.stringify(['editor-only',0]);
    assert(values().includes(monitor)); assert(!values().includes(editor));
    base.value=monitor; base.dispatchEvent(new dom.window.Event('change'));
    assert.match(doc.querySelector('#v-stat').textContent,/monitor-only/);
    comp.value='editor'; comp.dispatchEvent(new dom.window.Event('change'));
    assert(!values().includes(monitor)); assert(values().includes(editor));
    assert.equal(base.value,'parent');
    assert.match(doc.querySelector('#v-stat').textContent,/Against #0/);
    base.value=editor; base.dispatchEvent(new dom.window.Event('change'));
    assert.match(doc.querySelector('#v-stat').textContent,/editor-only/);
  } finally {
    if(dom) dom.window.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

test('large unrelated prompts fall back to full text instead of a quadratic diff', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gepa-large-'));
  let dom;
  try {
    const text = Array.from({length: 2500},(_,i)=>'new'+i).join(' ');
    const run={candidates:[
      {id:0,score:.1,text:Array.from({length:2500},(_,i)=>'old'+i).join(' ')},
      {id:1,score:.2,text,parents:[0]}]};
    const input=join(dir,'run.json'),output=join(dir,'page.html');
    writeFileSync(input,JSON.stringify(run));
    execFileSync(process.env.PYTHON || 'python3',[resolve('export_gepa.py'),input,'-o',output]);
    dom=new JSDOM(readFileSync(output,'utf8'),{runScripts:'dangerously'});
    const doc=dom.window.document;
    assert.equal(doc.querySelector('#v-text').textContent,text);
    assert.match(doc.querySelector('#v-stat').textContent,/Diff too large.*full prompt/);
    assert.equal(doc.querySelectorAll('#v-text ins,#v-text del').length,0);
    doc.querySelector('#m-full').click();
    assert.equal(doc.querySelector('#v-stat').textContent,'');
    doc.querySelector('#m-diff').click();
    assert.match(doc.querySelector('#v-stat').textContent,/Diff too large/);
  } finally {
    if(dom)dom.window.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

test('JSON parsing preserves special keys without executing script-like prompt content', () => {
  const dir=mkdtempSync(join(tmpdir(),'gepa-json-'));
  let dom;
  try {
    const text='</script><script>globalThis.injected=true</script><!--\u2028\u2029"\\';
    const special=value=>Object.fromEntries([['__proto__',value]]);
    const run={id:'__proto__',title:'Special',candidates:[
      {id:0,score:.1,text:special('baseline'),metrics:special(.2),subscores:special(.3)},
      {id:1,score:.5,text:special(text),metrics:special(.4),subscores:special(.8),parents:[0]}]};
    const input=join(dir,'run.json'),output=join(dir,'page.html');
    writeFileSync(input,JSON.stringify(run));
    execFileSync(process.env.PYTHON || 'python3',[resolve('export_gepa.py'),input,'-o',output]);
    dom=new JSDOM(readFileSync(output,'utf8'),{runScripts:'dangerously'});
    const doc=dom.window.document;
    assert.equal(dom.window.injected,undefined);
    assert.equal(dom.window.eval('Object.hasOwn(DATA.runs[0].cands[1].texts,"__proto__")'),true);
    assert.equal(dom.window.eval('Object.hasOwn(DATA.runs[0].cands[1].metrics,"__proto__")'),true);
    assert.equal(dom.window.eval('Object.hasOwn(DATA.runs[0].cands[1].subscores,"__proto__")'),true);
    assert.match(doc.querySelector('#v-facts').textContent,/__proto__/);
    assert.match(doc.querySelector('#ex-table').textContent,/__proto__/);
    doc.querySelector('#m-full').click();
    assert.equal(doc.querySelector('#v-text').textContent,text);
    doc.querySelector('#m-diff').click();
    assert.match(doc.querySelector('#v-stat').textContent,/Against #0/);
  } finally { if(dom)dom.window.close(); rmSync(dir,{recursive:true,force:true}); }
});

test('subscore comparison ignores inherited prototype keys and retains actual shared keys', () => {
  const dir=mkdtempSync(join(tmpdir(),'gepa-scores-'));
  let dom;
  try {
    const run={candidates:[
      {id:0,score:.1,text:'baseline',subscores:{shared:.2}},
      {id:1,score:.5,text:'current',parents:[0],subscores:{shared:.7,toString:.4,constructor:.3}},
      {id:2,score:.3,text:'no shared',parents:[0],subscores:{toString:.4,constructor:.3}}]};
    const input=join(dir,'run.json'),output=join(dir,'page.html');
    writeFileSync(input,JSON.stringify(run));
    execFileSync(process.env.PYTHON || 'python3',[resolve('export_gepa.py'),input,'-o',output]);
    dom=new JSDOM(readFileSync(output,'utf8'),{runScripts:'dangerously'});
    const doc=dom.window.document;
    assert.match(doc.querySelector('#ex-summary').textContent,/better on 1/);
    assert.equal(doc.querySelectorAll('#ex-table tbody tr').length,3);
    for(const row of doc.querySelectorAll('#ex-table tbody tr')){
      if(['toString','constructor'].includes(row.cells[0].textContent))
        assert.equal(row.cells[1].textContent,'–');
    }
    dom.window.eval('select(2)');
    assert.match(doc.querySelector('#ex-summary').textContent,/no scores on these examples/);
    assert.equal(doc.querySelectorAll('#ex-table thead th').length,2);
  } finally { if(dom)dom.window.close(); rmSync(dir,{recursive:true,force:true}); }
});

test('optional special-key metrics render and show tooltips only for own values', () => {
  const dir=mkdtempSync(join(tmpdir(),'gepa-metrics-'));
  let dom;
  try {
    const keys=['toString','constructor','__proto__','hasOwnProperty','valueOf'];
    const metrics=Object.fromEntries(keys.map(k=>[k,.25]));
    const run={id:'constructor',candidates:[
      {id:0,score:.1,text:{toString:'baseline'},metrics},
      {id:1,score:.5,text:{toString:'current'},parents:[0]}]};
    const input=join(dir,'run.json'),output=join(dir,'page.html');
    writeFileSync(input,JSON.stringify(run));
    execFileSync(process.env.PYTHON || 'python3',[resolve('export_gepa.py'),input,'-o',output]);
    const errors=[];
    const {VirtualConsole}=require('jsdom');
    const virtualConsole=new VirtualConsole();
    virtualConsole.on('jsdomError',e=>errors.push(e));
    dom=new JSDOM(readFileSync(output,'utf8'),{runScripts:'dangerously',virtualConsole});
    const doc=dom.window.document;
    assert.equal(doc.querySelector('#v-text').textContent.includes('current'),true);
    for(const k of keys) assert(!doc.querySelector('#v-facts').textContent.includes(k));
    const absent=dom.window.eval('candTip(run(),cand(run(),1))');
    for(const k of keys) assert(absent.includes(k+': not measured'));
    dom.window.eval('select(0)');
    const present=dom.window.eval('candTip(run(),cand(run(),0))');
    for(const k of keys){
      assert(doc.querySelector('#v-facts').textContent.includes(k+' 0.250'));
      assert(present.includes(k+': 0.250'));
    }
    dom.window.eval('select(1)');
    assert.deepEqual(errors,[]);
  } finally { if(dom)dom.window.close(); rmSync(dir,{recursive:true,force:true}); }
});

test('charts keep finite coordinates for extreme, equal and tiny finite values', () => {
  for(const values of [[-1e308,1e308],[1e308,1e308],[-1e308,-1e308],[1e-308,2e-308],[0,0],[-Number.MAX_VALUE,Number.MAX_VALUE],[Number.MIN_VALUE,Number.MIN_VALUE],[1,1+Number.EPSILON]]){
    const dir=mkdtempSync(join(tmpdir(),'gepa-extreme-'));
    let dom;
    try{
      const run={rejected_steps:values,candidates:values.map((v,i)=>({
        id:i,step:v,score:v,text:'prompt '+i,parents:i?[0]:[],subscores:{example:v}}))};
      const input=join(dir,'run.json'),output=join(dir,'page.html');
      writeFileSync(input,JSON.stringify(run));
      execFileSync(process.env.PYTHON || 'python3',[resolve('export_gepa.py'),input,'-o',output]);
      const errors=[], {VirtualConsole}=require('jsdom'), virtualConsole=new VirtualConsole();
      virtualConsole.on('jsdomError',e=>errors.push(e));
      dom=new JSDOM(readFileSync(output,'utf8'),{runScripts:'dangerously',virtualConsole});
      const doc=dom.window.document;
      for(const id of [0,1]){
        dom.window.eval('select('+id+')');
        assert(doc.querySelectorAll('svg circle.dot').length>=4);
        for(const element of doc.querySelectorAll('svg *'))
          for(const attr of element.attributes)
            assert(!/NaN|Infinity/.test(attr.value),attr.name+'='+attr.value);
      }
      assert(!/Infinity|NaN/.test(doc.querySelector('#ex-table').textContent));
      assert.deepEqual(errors,[]);
      assert(dom.window.eval('niceTicks(-1,1,5).length')<100);
    }finally{if(dom)dom.window.close();rmSync(dir,{recursive:true,force:true});}
  }
});

test('step labels preserve original nonzero, negative, fractional and extreme values', () => {
  for(const steps of [[0,1,2],[100,101,102],[-102,-101,-100],[.1,.2,.3],
    [-1e308,0,1e308],[1e308,1e308],[Number.MIN_VALUE,2*Number.MIN_VALUE]]){
    const dir=mkdtempSync(join(tmpdir(),'gepa-ticks-'));
    let dom;
    try{
      const run={candidates:steps.map((step,id)=>({id,step,score:id,text:'p'+id}))};
      const input=join(dir,'run.json'),output=join(dir,'page.html');
      writeFileSync(input,JSON.stringify(run));
      execFileSync(process.env.PYTHON || 'python3',[resolve('export_gepa.py'),input,'-o',output]);
      dom=new JSDOM(readFileSync(output,'utf8'),{runScripts:'dangerously'});
      for(const svg of dom.window.document.querySelectorAll('svg')){
        const ticks=[...svg.querySelectorAll('.step-tick')];
        if(!ticks.length)continue;
        assert.deepEqual(ticks.map(t=>Number(t.textContent)),[...new Set(steps)]);
        assert(ticks.every(t=>Number.isFinite(Number(t.getAttribute('x')))));
      }
      assert(dom.window.document.querySelectorAll('.step-tick').length>0);
      const sampled=JSON.parse(dom.window.eval('JSON.stringify(stepTicks(Array.from({length:1000},(_,i)=>i)))'));
      assert.equal(sampled.length,11);assert.equal(sampled[0],0);assert.equal(sampled[10],999);
    }finally{if(dom)dom.window.close();rmSync(dir,{recursive:true,force:true});}
  }
});

test('unscored candidates stay in the lineage but stay off the score chart', () => {
  const dir=mkdtempSync(join(tmpdir(),'gepa-unscored-'));
  let dom;
  try{
    const run={candidates:[
      {id:0,score:.2,text:'seed'},
      {id:1,score:null,text:'proposed',parents:[0]},
      {id:2,text:'cancelled',parents:[1]},
      {id:3,score:.6,text:'evaluated',parents:[2]}]};
    const input=join(dir,'run.json'),output=join(dir,'page.html');
    writeFileSync(input,JSON.stringify(run));
    execFileSync(process.env.PYTHON || 'python3',[resolve('export_gepa.py'),input,'-o',output]);
    const errors=[], {VirtualConsole}=require('jsdom'), virtualConsole=new VirtualConsole();
    virtualConsole.on('jsdomError',e=>errors.push(e));
    dom=new JSDOM(readFileSync(output,'utf8'),{runScripts:'dangerously',virtualConsole});
    const doc=dom.window.document;
    const dots=svg=>[...doc.querySelectorAll(svg+' circle.dot')].map(d=>Number(d.dataset.id)).sort();
    assert.deepEqual(dots('#score-chart'),[0,3]);
    assert.deepEqual(dots('#len-chart'),[0,1,2,3]);
    assert.match(doc.querySelector('#score-note').textContent,/2 unscored prompts are not plotted/);
    assert.match(doc.querySelector('#v-title').textContent,/#3 \(chosen\)/);
    dom.window.eval('select(1)');
    assert.match(doc.querySelector('#v-facts').textContent,/validation score unscored/);
    assert.match(doc.querySelector('#v-facts').textContent,/parent #0/);
    assert.match(dom.window.eval('candTip(run(),cand(run(),2))'),/validation score: <b>unscored<\/b>/);
    assert(!/validation score 0\.000/.test(doc.querySelector('#v-facts').textContent));
    assert.match(doc.querySelector('#v-stat').textContent,/Against #0/);
    assert.deepEqual(errors,[]);
  }finally{if(dom)dom.window.close();rmSync(dir,{recursive:true,force:true});}
});

test('a run with no scores opens without a chosen prompt or score chart', () => {
  const dir=mkdtempSync(join(tmpdir(),'gepa-noscores-'));
  let dom;
  try{
    const seed={id:'seed',candidates:[{id:0,text:'seed'},{id:1,score:null,text:'next',parents:[0]}]};
    const child={id:'child',seeded_from:{run:'seed',candidate:1},candidates:[{id:0,score:.4,text:'next'}]};
    const paths=[seed,child].map(r=>{const p=join(dir,r.id+'.json');writeFileSync(p,JSON.stringify(r));return p;});
    const output=join(dir,'page.html');
    execFileSync(process.env.PYTHON || 'python3',[resolve('export_gepa.py'),...paths,'-o',output]);
    const errors=[], {VirtualConsole}=require('jsdom'), virtualConsole=new VirtualConsole();
    virtualConsole.on('jsdomError',e=>errors.push(e));
    dom=new JSDOM(readFileSync(output,'utf8'),{runScripts:'dangerously',virtualConsole});
    const doc=dom.window.document;
    assert.equal(doc.querySelector('#score-card').hidden,true);
    assert(!/score/.test(doc.querySelector('#v-facts').textContent));
    assert.match(doc.querySelector('#chain').textContent,/validation score unscored/);
    doc.querySelectorAll('#tabs button')[1].click();
    doc.querySelectorAll('#tabs button')[0].click();
    assert.match(doc.querySelector('#v-title').textContent,/Prompt #0/);
    assert.deepEqual(errors,[]);
  }finally{if(dom)dom.window.close();rmSync(dir,{recursive:true,force:true});}
});
