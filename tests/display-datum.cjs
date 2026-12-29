const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
function page(file) {
  const html = fs.readFileSync(file, 'utf8');
  const elements = {};
  const el = id => elements[id] ||= {style:{}, value:'', checked:false, innerHTML:'', addEventListener(e, fn){this[e]=fn}, appendChild(){}, getContext(){return {}}};
  for (const match of html.matchAll(/<select id="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) {
    const options = [...match[2].matchAll(/<option value="([^"]+)"([^>]*)>/g)];
    if (!options.length) continue;
    el(match[1]).value = (options.find(o => o[2].includes('selected')) || options[0])[1];
  }
  const context = vm.createContext({console, Date, setInterval(){}, clearInterval(){},
    document:{getElementById:el, createElement:()=>({})}, window:{addEventListener(){}},
    Papa:{parse(url, options){const rows=fs.readFileSync(url.split('?')[0],'utf8').trim().split(/\r?\n/).map(r=>r.split(',')); options.complete({data:rows})}},
    Plotly:{purge(){},react(id,traces,layout){context.plot={traces,layout}},downloadImage(){}},
    Chart: Object.assign(function(ctx, config){context.chartConfig=config;this.destroy=()=>{}}, {register(){}}),
    fetch:async url=>({ok:true,json:async()=>JSON.parse(fs.readFileSync(url.split('?')[0],'utf8'))})});
  vm.runInContext([...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map(m=>m[1]).join('\n'), context);
  return {context, el, run:code=>vm.runInContext(code,context)};
}
test('default, all stations, datum round trips and aligned flood/forecast/observations',()=>{
  const p=page('index.html');
  assert.equal(p.el('datumSelect').value,'MHHW');
  for(const id of p.run('Object.values(STATIONS).filter(s=>!s.observationOnly).map(s=>s.id)')) {
    p.run(`loadStation('${id}')`);
    const mhhw=JSON.parse(JSON.stringify(p.context.plot));
    assert.match(mhhw.layout.yaxis.title.text,/MHHW/);
    p.el('datumSelect').value='MLLW'; p.el('datumSelect').change();
    const mllw=JSON.parse(JSON.stringify(p.context.plot));
    const offset=p.run(`STATIONS['${id}'].datumOffsetMHHW`);
    for(let t=0;t<mllw.traces.length;t++) for(let i=0;i<mllw.traces[t].y.length;i++) {
      const value=mllw.traces[t].y[i];
      if(value!=null) assert.ok(Math.abs(value-mhhw.traces[t].y[i]-offset)<1e-9);
    }
    if(id==='8760922') {assert.equal(mllw.traces[0].y[0],3.5);assert.ok(Math.abs(mhhw.traces[0].y[0]-2.33)<1e-9);}
    p.el('datumSelect').value='MHHW';p.el('datumSelect').change();
    assert.deepEqual(JSON.parse(JSON.stringify(p.context.plot)),mhhw);
  }
});
test('surge dashboard defaults to MHHW, converts heights only and preserves raw data',async()=>{
  const p=page('surge.html');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(p.run('selectedDatum'),'MHHW');
  const raw=JSON.parse(fs.readFileSync('data/surge_dashboard/chart_data.json','utf8'));
  p.run('selectedDatum="MLLW"');
  const mllw=p.run(`dashboardForDisplay(${JSON.stringify(raw)})`);
  p.run('selectedDatum="MHHW"');
  const mhhw=p.run(`dashboardForDisplay(${JSON.stringify(raw)})`);
  for(let i=0;i<raw.series.length;i++) {
    for(const key of ['twl_ft','twl10_ft','twl90_ft','tide_ft','obs_ft']) if(raw.series[i][key]!=null) assert.ok(Math.abs(mllw.series[i][key]-mhhw.series[i][key]-0.41)<1e-9);
    assert.equal(mhhw.series[i].surge_ft,raw.series[i].surge_ft);
  }
  assert.equal(JSON.stringify(mllw),JSON.stringify(raw));
});
test('surge dashboard recovers after an error removes toggle controls',async()=>{
  const p=page('surge.html');
  await new Promise(resolve=>setImmediate(resolve));
  const lookup=p.context.document.getElementById;
  let missing = 4;
  p.context.document.getElementById=id=>id.startsWith('toggle') && missing-- > 0 ? null : lookup(id);
  assert.doesNotThrow(()=>p.run('renderDashboard()'));
});
test('Pilots offset matches preserved station-specific NOAA metadata',()=>{
  const reference=JSON.parse(fs.readFileSync('docs/pilots-station-noaa-datums.json','utf8'));
  assert.equal(reference.units,'feet');
  const elevations=Object.fromEntries(reference.datums.map(d=>[d.name,d.value]));
  const p=page('index.html');
  assert.ok(Math.abs(p.run('STATIONS["8760922"].datumOffsetMHHW')-(elevations.MHHW-elevations.MLLW))<1e-9);
});
test('a late station response cannot replace the newly selected station',()=>{
  const p=page('index.html');const pending=[];
  const parse=p.context.Papa.parse;
  p.context.Papa.parse=(url,options)=>pending.push(()=>parse(url,options));
  p.run('loadStation("8760922")');p.run('loadStation("8747437")');
  pending[1]();const latest=JSON.stringify(p.context.plot);
  pending[0]();assert.equal(JSON.stringify(p.context.plot),latest);
});
test('observation stations render only measured levels and aligned native thresholds',async()=>{
 const p=page('index.html');
 assert.equal(p.run('Object.values(STATIONS).filter(s=>s.observationOnly).length'),5);
 for(const [id,datum,threshold] of [['BSGL1','NAVD88',2.5],['BYGL1','MSL',1.2],['MAUL1','NAVD88',4],['8741533','MLLW',3.0],['8764227','MLLW',5.3]]){
  p.el('stationSelect').value=id;p.run(`loadStation('${id}')`);await new Promise(resolve=>setImmediate(resolve));
  if(id==='8741533' || id==='8764227') {p.el('datumSelect').value='MLLW';p.el('datumSelect').change();}
  const plot=p.context.plot;
  assert.match(plot.layout.yaxis.title.text,new RegExp(datum));
  assert.equal(plot.traces.length,2);assert.equal(plot.traces[0].y[0],threshold);
  assert.equal(plot.traces[1].connectgaps,false);
  const source=JSON.parse(fs.readFileSync(`data/observations/${id}.json`));
  const last=source.observations.filter(r=>r.value!==null).at(-1);
  if (last) {
   assert.ok(Math.abs(plot.traces[1].y.filter(v=>v!==null).at(-1)-(last.value+source.nativeToDisplay))<1e-9);
   assert.match(p.el('latestPill').textContent,/ft/);
  } else {
   assert.equal(plot.traces[1].y.length, 0, 'new station must not fabricate observations');
   assert.match(p.el('status').textContent,/No usable observations/);
  }
  if(id==='8741533' || id==='8764227'){
   p.el('datumSelect').value='MHHW';p.el('datumSelect').change();
   assert.ok(Math.abs(p.context.plot.traces[0].y[0]-(id==='8741533'?1.47:3.69))<1e-9);
  }
  if(id==='BYGL1'){
   p.el('datumSelect').value='NAVD88';p.el('datumSelect').change();
   assert.ok(Math.abs(p.context.plot.traces[0].y[0]-1.68)<1e-9);
  }
 }
 p.run('loadStation("8761927")');assert.equal(p.el('datumSelect').value,'MHHW');
});
test('missing, stale and unavailable observations never leave a forecast chart behind',async()=>{
 const p=page('index.html');
 const source=JSON.parse(fs.readFileSync('data/observations/BSGL1.json'));
 p.context.fetch=async()=>({ok:true,json:async()=>({...source,observations:[],error:'Source unavailable'})});
 p.el('stationSelect').value='BSGL1';p.run('loadStation("BSGL1")');
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(p.context.plot.traces.length,2);
 assert.equal(p.context.plot.traces[1].y.length,0);
 assert.match(p.el('status').textContent,/No usable observations/);
 p.context.fetch=async()=>({ok:true,json:async()=>({...source,observations:[{time:'2000-01-01T00:00:00Z',value:1},{time:'2000-01-01T00:15:00Z',value:null}]})});
 p.run('loadStation("BSGL1")');await new Promise(resolve=>setImmediate(resolve));
 assert.match(p.el('status').textContent,/Stale/);
 p.context.fetch=async()=>({ok:false});
 p.run('loadStation("BSGL1")');await new Promise(resolve=>setImmediate(resolve));
 assert.match(p.el('status').textContent,/observations unavailable/);
});
test('late observation response cannot replace a PETSS station',async()=>{
 const p=page('index.html');let resolve;
 p.context.fetch=()=>new Promise(r=>resolve=r);
 p.run('loadStation("BSGL1")');p.run('loadStation("8761927")');
 const before=JSON.stringify(p.context.plot);
 resolve({ok:true,json:async()=>JSON.parse(fs.readFileSync('data/observations/BSGL1.json'))});
 await new Promise(r=>setImmediate(r));assert.equal(JSON.stringify(p.context.plot),before);
});

test('station hover uses 90% exceedance lower and 10% exceedance upper; bad pairs remain unavailable',()=>{
  const p=page('index.html');
  // Actual Shell Beach Dec 31 06Z values, plus tie, missing and inverted fixtures.
  p.context.Papa.parse=(_url,opts)=>opts.complete({data:[
    'TIME,TIDE,OB,SURGE,BIAS,TWL,SURGE90p,TWL90p,SURGE10p,TWL10p'.split(','),
    '202612310600,0.539,,0.500,-0.115,0.924,0.400,0.824,0.700,1.124'.split(','),
    '202612310700,0.5,,0.5,,1,0.5,1,0.5,1'.split(','),
    '202612310800,0.5,,0.5,,1,,,0.7,1.2'.split(','),
    '202612310900,0.5,,0.5,,1,0.7,1.2,0.3,0.8'.split(',')
  ]});
  p.run('loadStation("8761305")');
  p.el('datumSelect').value='MLLW';p.el('datumSelect').change();
  let forecast=p.context.plot.traces.find(t=>t.name==='Forecast water level');
  assert.deepEqual(JSON.parse(JSON.stringify(forecast.customdata.map(d=>d.slice(0,2)))), [[0.824,1.124],[1,1],[null,null],[null,null]]);
  assert.match(forecast.hovertemplate,/exceedance/i);
  assert.match(forecast.customdata[0][2],/0\.82.*1\.12/);
  assert.match(forecast.customdata[2][2],/unavailable/i);
  assert.match(forecast.customdata[3][2],/unavailable/i);
  const top=p.context.plot.traces.find(t=>t.name.includes('upper bound'));
  const bottom=p.context.plot.traces.find(t=>t.fill==='tonexty');
  assert.deepEqual(JSON.parse(JSON.stringify(top.y)),[1.124,1,null,null]);
  assert.deepEqual(JSON.parse(JSON.stringify(bottom.y)),[0.824,1,null,null]);
  p.el('datumSelect').value='MHHW';p.el('datumSelect').change();
  forecast=p.context.plot.traces.find(t=>t.name==='Forecast water level');
  assert.ok(Math.abs(forecast.customdata[0][0]-(0.824-0.97))<1e-9);
  assert.ok(Math.abs(forecast.customdata[0][1]-(1.124-0.97))<1e-9);
  assert.ok(Math.abs(forecast.y[0]-(0.924-0.97))<1e-9);
});

test('New Canal surge and TWL exceedance bounds are labeled and invalid pairs are not drawn',async()=>{
  const p=page('surge.html');
  await new Promise(resolve=>setImmediate(resolve));
  const raw=JSON.parse(fs.readFileSync('data/surge_dashboard/chart_data.json','utf8'));
  // Frozen Dec. 29 source fixture: New Canal Jan. 1 03Z. Live archive rolls.
  const row={time_utc:'2027-01-01T03:00:00Z',time_local:'2026-12-31 21:00 CST',surge_ft:0.3,surge90_ft:0.3,surge10_ft:0.4,twl_ft:0.016,twl90_ft:0.016,twl10_ft:0.116,tide_ft:-0.159};
  const series=[row,{...row,surge90_ft:0.4,surge10_ft:0.3,twl90_ft:2,twl10_ft:1},
    {...row,surge90_ft:null,twl10_ft:null},{...row,surge90_ft:0.4,surge10_ft:0.4,twl90_ft:1,twl10_ft:1}];
  p.run('selectedDatum="MLLW"');
  p.run(`buildChart(${JSON.stringify({...raw,series})})`);
  const ds=p.context.chartConfig.data.datasets;
  assert.match(ds[0].label,/10% exceedance.*upper/i);
  assert.match(ds[1].label,/10–90% exceedance band/i);
  assert.deepEqual(Array.from(ds[0].data),[0.4,null,null,0.4]);
  assert.deepEqual(Array.from(ds[1].data),[0.3,null,null,0.4]);
  assert.deepEqual(Array.from(ds[2].data),[row.twl10_ft,null,null,1]);
  assert.deepEqual(Array.from(ds[3].data),[row.twl90_ft,null,null,1]);
  const label=p.context.chartConfig.options.plugins.tooltip.callbacks.label;
  assert.match(label({dataset:ds[1],datasetIndex:1,parsed:{y:0.3}}),/90% exceedance.*lower.*0\.30 ft departure/i);
  assert.match(label({dataset:ds[3],datasetIndex:3,parsed:{y:row.twl90_ft}}),/90% exceedance.*lower.*ft MLLW/i);
  assert.equal(ds[4].data[0],row.surge_ft);
  assert.equal(ds[5].data[0],row.twl_ft);
});
