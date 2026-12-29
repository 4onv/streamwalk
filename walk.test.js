'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {spawnSync} = require('node:child_process');
const {analyze,book} = require('./walk');
const demo = fs.readFileSync(__dirname+'/demo.csv','utf8').trim();
const partial = fs.readFileSync(__dirname+'/partial.csv','utf8').trim();
const header = demo.split(/\r?\n/)[0];
const input = (...lines)=>[header,...lines].join('\n');
const cli = (...args)=>spawnSync(process.execPath,['walk.js',...args],{cwd:__dirname,encoding:'utf8'});

test('the recycle balances globally while unit discrepancies cancel',()=>{
  const r=analyze(demo);
  assert.equal(r.units.length,6);
  assert.equal(r.streams.length,9);
  assert.equal(r.boundary.inKgH,800);
  assert.equal(r.boundary.outKgH,800);
  assert.deepEqual(r.units.filter(u=>u.status==='Review').map(u=>[u.tag,u.residualKgH]),
    [['V-101',5],['P-101',-5]]);
  assert.equal(r.units.reduce((s,u)=>s+u.residualKgH,0),r.boundary.residualKgH);
});
test('isolated missing mass does not contaminate unrelated checks',()=>{
  const r=analyze(partial);
  assert.equal(r.boundary.status,'Unknown');
  assert.equal(r.units.find(u=>u.tag==='V 1').outKgH,null);
  assert.equal(r.units.find(u=>u.tag==='V-1').status,'Within tolerance');
  assert.equal(r.units.find(u=>u.tag==='end').status,'Within tolerance');
  assert.equal(r.streams[3].temp_c,null);
});
test('zero is measured and empty sides are unknown',()=>{
  const r=analyze(input('1,,A,0,0,0,0','2,A,B,0,,,'));
  assert.equal(r.units[0].residualKgH,0);
  assert.equal(r.units[1].status,'Unknown');
  assert.deepEqual(r.units[1].reasons,['No outlet']);
  assert.equal(r.boundary.residualKgH,null);
});
test('exact decimal arithmetic and tolerance inclusive on both sides',()=>{
  const x=input('1,,A,0.1,,,','2,,A,0.2,,,','3,A,,0.300,,,');
  assert.equal(analyze(x).boundary.residualKgH,0);
  assert.equal(analyze(demo,'4.999').units.filter(u=>u.status==='Review').length,2);
  assert.ok(analyze(demo,'5').units.every(u=>u.status==='Within tolerance'));
});
test('line numbers and quoted tags survive BOM, blank rows, CRLF and escaped quotes',()=>{
  const x='\uFEFF'+input('','"A, ""B""",,Cooler (E-101),1,-10,0.1,100').replaceAll('\n','\r\n');
  const r=analyze(x);
  assert.equal(r.streams[0].stream,'A, "B"');
  assert.equal(r.streams[0].row,3);
  assert.equal(r.units[0].tag,'Cooler (E-101)');
});
test('ambiguous, malformed and missing records fail with a useful location',()=>{
  for(const bad of ['1,A,A,0,,,',',A,B,1,,,','1,,,1,,,','a,A,B,1,','1,"A"x,,1,,,',
      '1, A,,1,,,','1,"A,,1,,,','1,A\tB,,1,,,','1,A\u202e,,1,,,','1,a"b,,1,,,']){
    assert.throws(()=>analyze(input(bad)),/Line 2/);
  }
  assert.throws(()=>analyze(input('x,,A,1,,,','x,A,,1,,,')),/lines 2 and 3/);
  assert.throws(()=>analyze(header),/at least/);
  assert.throws(()=>analyze('wrong'),/header/);
});
test('range checks reject invalid numbers and excessive precision',()=>{
  for(const values of ['-1,,,','1e2,,,','0.0001,,,','1,-274,,','1,,-1,','1,,,101','NaN,,,','1,,,2%'])
    assert.throws(()=>analyze(input('x,,A,'+values)),/Line 2/);
  for(const t of ['','-1','1.5555','abc'])assert.throws(()=>analyze(demo,t),/Tolerance/);
});
test('numeric extremes and size caps',()=>{
  const lines=Array.from({length:1000},(_,i)=>i+',,unit,1000000000,,,');
  assert.equal(analyze(input(...lines)).boundary.inKgH,1e12);
  assert.throws(()=>analyze(input(...lines,'extra,,unit,0,,,')),/1,000/);
  assert.throws(()=>analyze('a'.repeat(1048577)),/MiB/);
});
test('a closed recycle has unit totals but no boundary check',()=>{
  const r=analyze(input('1,A,B,3,,,','2,B,A,3,,,'));
  assert.ok(r.units.every(u=>u.residualKgH===0));
  assert.equal(r.boundary.status,'Unknown');
});
test('the overall residual captures the sum of individually small losses',()=>{
  const r=analyze(input('1,,A,10,,,','2,A,B,9,,,','3,B,,8,,,'),1);
  assert.ok(r.units.every(u=>u.status==='Within tolerance'));
  assert.equal(r.boundary.status,'Review');
});
test('sheet identities are independent of punctuation or reserved names',()=>{
  const r=analyze(partial), html=book(r);
  assert.equal(new Set(r.units.map(u=>u.id)).size,3);
  for(const u of r.units){
    assert.ok(html.includes('href="#'+u.id+'"'));
    assert.ok(html.includes('id="'+u.id+'"'));
  }
  assert.deepEqual(analyze(input('1,__proto__,constructor,1,,,')).units.map(u=>u.tag),['__proto__','constructor']);
});
test('HTML treats hostile tags and source labels as literal text',()=>{
  const html=book(analyze(input('<script>,,<img src=x>,5,,,')),'</title><script>');
  assert.doesNotMatch(html,/<script|<img/i);
  assert.match(html,/&lt;script&gt;/);
});
test('CLI check distinguishes review, unknown, success and bad input',()=>{
  assert.deepEqual(JSON.parse(cli('demo.csv').stdout),analyze(demo));
  assert.equal(cli('demo.csv','--check').status,1);
  assert.equal(cli('partial.csv','--check').status,1);
  assert.equal(cli('demo.csv','--check','--tolerance=5').status,0);
  assert.match(cli('demo.csv','--html').stdout,/treat as synthetic/);
  for(const args of [[],['.'],['demo.csv','--bad'],['demo.csv','--tolerance=']]){
    const p=cli(...args);assert.equal(p.status,2);assert.equal(p.stdout,'');
  }
});
test('the embedded examples match both downloadable CSV files',()=>{
  const html=fs.readFileSync(__dirname+'/index.html','utf8').replaceAll('\r','');
  for(const data of [demo,partial])assert.ok(html.includes(data.replaceAll('\r','')));
});

test('a shared stream explains opposite discrepancies without editing the original',()=>{
  const r=analyze(demo);
  assert.deepEqual(r.candidates,[{stream:'S-05',row:6,from:'V-101',to:'P-101',deltaKgH:5,hypotheticalKgH:690}]);
  assert.equal(r.streams[4].kg_h,685);
  const changed=analyze(demo.replace('685,81','690,81'));
  assert.ok(changed.units.every(u=>u.residualKgH===0));
  assert.deepEqual(analyze(demo,5).candidates,[]);
  assert.match(book(r),/would give 690 kg\/h/);
});
test('parallel streams give independent alternatives and exclude negative hypotheses',()=>{
  const a=input('f,,A,10,,,','x,A,B,4,,,','y,A,B,8,,,','p,B,,10,,,');
  assert.deepEqual(analyze(a).candidates.map(c=>c.hypotheticalKgH),[2,6]);
  assert.deepEqual(analyze(a.replaceAll(',10,',',6,')).candidates.map(c=>c.stream),['y']);
  assert.deepEqual(analyze(a.replace('p,B,,10','p,B,,10.001')).candidates,[]);
  assert.deepEqual(analyze(partial).candidates,[]);
});

test('separate process train errors cannot cancel in a passing check',()=>{
  const text=fs.readFileSync(__dirname+'/trains.csv','utf8');
  const r=analyze(text,1);
  assert.ok(r.units.every(u=>u.status==='Within tolerance'));
  assert.equal(r.boundary.residualKgH,0);
  assert.deepEqual(r.groups.map(g=>g.residualKgH),[2,-2]);
  assert.equal(cli('trains.csv','--check','--tolerance=1').status,1);
  assert.equal(cli('trains.csv','--check','--tolerance=2').status,0);
  assert.match(book(r),/Connected groups/);
});
test('traverse both ways and keep a closed recycle separate',()=>{
  const r=analyze(input('x,C,A,2,,,','y,B,C,2,,,','p,A,,2,,,','f,,B,2,,,','a,D,E,3,,,','b,E,D,3,,,'));
  assert.deepEqual(r.groups[0].tags.sort(),['A','B','C']);
  assert.equal(r.groups[0].residualKgH,0);
  assert.equal(r.groups[1].status,'Unknown');
  assert.equal(r.groups.length,2);
});
test('missing flows and HTML escaping stay local to the affected group',()=>{
  const r=analyze(input('a,,<unit>,,,,','b,<unit>,,1,,,','c,,ok,2,,,','d,ok,,2,,,'));
  assert.equal(r.groups[0].status,'Unknown');
  assert.equal(r.groups[1].status,'Within tolerance');
  assert.doesNotMatch(book(r),/<unit>/);
});
