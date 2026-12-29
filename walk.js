'use strict';
const StreamWalk = (() => {
  const header = 'stream,from,to,kg_h,temp_c,bar_a,vapor_mol_pct';
  const maxBytes = 1024 * 1024;
  const encoder = new TextEncoder();
  const escape = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;')
    .replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
  const fmt = v => v === null ? '—' : v.toLocaleString('en-US',{maximumFractionDigits:6});
  const sign = v => v === null ? '—' : (v > 0 ? '+' : '') + fmt(v);

  // One physical line per record. Keep quoted delimiters and doubled quotes.
  function fields(line, row) {
    const out = [];
    let value = '', quoted = false, closed = false;
    const bad = () => {throw Error('Line '+row+' has a malformed or multiline quoted field.')};
    for (let i=0;i<line.length;i++) {
      const ch = line[i];
      if (quoted) {
        if (ch !== '"') value += ch;
        else if (line[i+1] === '"') { value += '"'; i++; }
        else { quoted = false; closed = true; }
      } else if (ch === ',') {
        out.push(value); value = ''; closed = false;
      } else if (closed) bad();
      else if (ch === '"') {
        if (value) bad();
        quoted = true;
      } else value += ch;
    }
    if (quoted) bad();
    out.push(value);
    if (out.length !== 7) throw Error('Line '+row+' needs seven columns. Keep commas for missing readings.');
    return out;
  }

  function flow(value, label) {
    if (!/^[0-9]{1,10}(?:\.[0-9]{1,3})?$/.test(value) || Number(value)>1e9)
      throw Error(label+' must be 0–1,000,000,000 kg/h with up to three decimal places.');
    return Math.round(Number(value)*1000);
  }
  function reading(value, key, row, low, high) {
    if (value === '') return null;
    if (!/^-?[0-9]{1,10}(?:\.[0-9]{1,6})?$/.test(value) || +value<low || +value>high)
      throw Error('Line '+row+' needs '+key+' between '+low+' and '+high+' or a blank.');
    return Number(value);
  }
  function parse(text) {
    if (typeof text !== 'string' || encoder.encode(text).length>maxBytes) throw Error('CSV must be at most 1 MiB.');
    const lines = text.replace(/^\uFEFF/,'').split(/\r\n|\n|\r/);
    if (lines[0]!==header) throw Error('Expected this header: '+header);
    const seen = new Map(), streams = [];
    for (let i=1;i<lines.length;i++) {
      if (!lines[i]) continue;
      const row=i+1;
      const [stream,from,to,kg,t,p,v] = fields(lines[i],row);
      if (!stream || (!from && !to) || from===to)
        throw Error('Line '+row+' needs a stream ID and distinct endpoints. Only one endpoint can be blank.');
      for (const id of [stream,from,to]) {
        if (id.trim()!==id || id.length>80 || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(id))
          throw Error('Line '+row+' has a tag with extra whitespace, controls or more than 80 characters.');
      }
      if (seen.has(stream)) throw Error('Duplicate stream on lines '+seen.get(stream)+' and '+row+'.');
      seen.set(stream,row);
      streams.push({row,stream,from,to,kg_h:kg===''?null:flow(kg,'Line '+row+' flow')/1000,
        temp_c:reading(t,'temp_c',row,-273.15,1e6),bar_a:reading(p,'bar_a',row,0,1e6),
        vapor_mol_pct:reading(v,'vapor_mol_pct',row,0,100)});
      if (streams.length>1000) throw Error('Use at most 1,000 streams.');
    }
    if (!streams.length) throw Error('Add at least one stream after the header.');
    return streams;
  }

  function analyze(text,tolerance='0') {
    const limit=flow(String(tolerance),'Tolerance');
    const streams=parse(text), units=new Map(), boundary={inlets:[],outlets:[]};
    function get(tag) {
      if (!units.has(tag)) units.set(tag,{tag,id:'u'+(units.size+1),inlets:[],outlets:[]});
      return units.get(tag);
    }
    for (const s of streams) {
      if (s.from) get(s.from).outlets.push(s);
      else boundary.inlets.push(s);
      if (s.to) get(s.to).inlets.push(s);
      else boundary.outlets.push(s);
    }
    // Integer grams per hour keep decimal threshold comparisons exact.
    function total(side) {
      if (!side.length || side.some(s=>s.kg_h===null)) return null;
      return side.reduce((n,s)=>n+Math.round(s.kg_h*1000),0);
    }
    function account({inlets,outlets,...rest}) {
      const a=total(inlets),b=total(outlets),diff=a===null||b===null?null:a-b;
      const reasons=[];
      if (!inlets.length) reasons.push('No inlet');
      if (!outlets.length) reasons.push('No outlet');
      if ([...inlets,...outlets].some(s=>s.kg_h===null)) reasons.push('Missing flow');
      return {...rest,inlets:inlets.map(s=>s.stream),outlets:outlets.map(s=>s.stream),
        inKgH:a===null?null:a/1000,outKgH:b===null?null:b/1000,residualKgH:diff===null?null:diff/1000,
        status:diff===null?'Unknown':Math.abs(diff)>limit?'Review':'Within tolerance',reasons};
    }
    // Boundary endpoints are not nodes. Each weakly connected component
    // has its own external streams, even when the overall balance closes.
    const remaining=new Set(units.keys()),groups=[];
    for(const seed of units.keys()){
      if(!remaining.delete(seed))continue;
      const tags=[seed],inlets=[],outlets=[];
      for(const tag of tags){
        const unit=units.get(tag);
        for(const stream of unit.inlets){
          if(!stream.from)inlets.push(stream);
          else if(remaining.delete(stream.from))tags.push(stream.from);
        }
        for(const stream of unit.outlets){
          if(!stream.to)outlets.push(stream);
          else if(remaining.delete(stream.to))tags.push(stream.to);
        }
      }
      groups.push(account({number:groups.length+1,tags,inlets,outlets}));
    }
    const accounts=[...units.values()].map(account);
    const indexed=new Map(accounts.map(u=>[u.tag,u]));
    const candidates=[];
    for(const s of streams) {
      const a=indexed.get(s.from),b=indexed.get(s.to);
      if(a?.status!=='Review'||b?.status!=='Review'||a.residualKgH!==-b.residualKgH)continue;
      // Raising one stream by the source residual subtracts it at that unit
      // and adds it at the destination. Never modify a measurement.
      const adjusted=Math.round(s.kg_h*1000)+Math.round(a.residualKgH*1000);
      if(adjusted>=0 && adjusted<=1e12) candidates.push({
        stream:s.stream,row:s.row,from:s.from,to:s.to,
        deltaKgH:a.residualKgH,hypotheticalKgH:adjusted/1000
      });
    }
    return {schemaVersion:1,toleranceKgH:limit/1000,streams,boundary:account(boundary),
      units:accounts,candidates,groups};
  }

  function sheet(report,unit) {
    const byStream=new Map(report.streams.map(s=>[s.stream,s]));
    const units=new Map(report.units.map(u=>[u.tag,u.id]));
    const link=tag=>tag?'<a href="#'+units.get(tag)+'">'+escape(tag)+'</a>':'<span>Boundary</span>';
    const side=(keys,inlet)=>'<div class="side"><strong>'+(inlet?'Inlets':'Outlets')+'</strong>'+
      keys.map(k=>{
        const s=byStream.get(k);
        return '<div class="branch"><b>'+escape(k)+'</b> · '+fmt(s.kg_h)+' kg/h<br>'+
          (inlet?'From ':'To ')+link(inlet?s.from:s.to)+'</div>';
      }).join('')+(keys.length?'':'<p>None listed</p>')+'</div>';
    const rows=(keys,inlet)=>keys.map(k=>{
      const s=byStream.get(k);
      return '<tr><td>'+s.row+'</td><td>'+(inlet?'In':'Out')+'</td><td>'+escape(k)+'</td><td>'+
        link(inlet?s.from:s.to)+'</td>'+[s.kg_h,s.temp_c,s.bar_a,s.vapor_mol_pct].map(v=>'<td>'+fmt(v)+'</td>').join('')+'</tr>';
    }).join('');
    const candidates=report.candidates.filter(c=>c.from===unit.tag||c.to===unit.tag);
    const hint=candidates.length?'<div class="hint"><b>Equal and opposite residuals</b>'+
      '<p>Each change below would close both units by itself. Check the source data before drawing conclusions.</p>'+
      candidates.map(c=>'<div>Line '+c.row+' · '+escape(c.stream)+' · '+escape(c.from)+' → '+escape(c.to)+
      ' · '+sign(c.deltaKgH)+' kg/h would give '+fmt(c.hypotheticalKgH)+' kg/h</div>').join('')+'</div>':'';
    return '<section class="sheet" id="'+unit.id+'"><div class="title"><h2>'+escape(unit.tag)+'</h2>'+
      '<strong class="status '+(unit.status==='Within tolerance'?'':'warn')+'">'+unit.status+'</strong></div>'+
      '<div class="route">'+side(unit.inlets,true)+'<div class="center"><b>In − out</b><strong>'+
      sign(unit.residualKgH)+'</strong> kg/h<small>'+fmt(unit.inKgH)+' in · '+fmt(unit.outKgH)+' out</small></div>'+
      side(unit.outlets,false)+'</div>'+
      (unit.reasons.length?'<p>Cannot check mass balance. '+unit.reasons.join(' · ')+'.</p>':'')+
      '<div class="scroll" tabindex="0" role="region" aria-label="Stream readings"><table><thead><tr>'+
      ['Line','Side','Stream','Neighbor','kg/h','°C','bar(a)','Vapor mol%'].map(h=>'<th>'+h+'</th>').join('')+
      '</tr></thead><tbody>'+rows(unit.inlets,true)+rows(unit.outlets,false)+'</tbody></table></div>'+hint+'</section>';
  }
  const styles=`
  *{box-sizing:border-box}
  body{font:16px/1.45 "Segoe UI",Arial,sans-serif;color:#142f3b;background:white;margin:0 auto;max-width:1200px;padding:28px}
  a{color:#006c67;text-underline-offset:3px;font-weight:600}
  h1,h2,p{margin:0 0 12px}
  .title{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px}
  .title h2{font-size:30px;letter-spacing:-.7px;margin:0;overflow-wrap:anywhere;white-space:pre-wrap}
  .status{color:#00615d;background:#e2f5ef;padding:5px 11px;border-radius:5px;font-size:14px}
  .status.warn{color:#9d3513;background:#ffede4}
  .hint{background:#fff5e9;border-left:4px solid #bc562e;padding:12px 16px;color:#76351c;font-size:15px;margin-top:18px;overflow-wrap:anywhere}
  .hint p{margin:3px 0 8px}
  .hint div{white-space:pre-wrap;font-variant-numeric:tabular-nums}
  .sheet{margin:24px 0;scroll-margin-top:18px}
  .route{display:grid;grid-template-columns:1fr 1.05fr 1fr;align-items:center;gap:40px;background:#edf4f3;padding:24px;border-radius:12px;margin:19px 0 26px}
  .side,.center{min-width:0;overflow-wrap:anywhere}
  .branch{position:relative;background:white;border:1px solid #bbcdce;border-radius:6px;padding:12px;margin:10px 0;font-size:14px;font-variant-numeric:tabular-nums}
  .branch b,.branch a,td a,td:nth-child(3),.index a{white-space:pre-wrap;overflow-wrap:anywhere}
  .center{text-align:center;color:white;background:#124450;border-radius:14px;padding:21px 8px;position:relative}
  .center strong,.center small{display:block;font-variant-numeric:tabular-nums}
  .center strong{font-size:clamp(22px,3vw,38px);letter-spacing:-1px}
  .center small{color:#c4e6e2;margin-top:12px}
  .center:before,.center:after{content:'→';position:absolute;top:50%;transform:translateY(-54%);font:32px Arial;color:#006c67}
  .center:before{left:-36px}.center:after{right:-36px}
  .scroll{overflow:auto}
  table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums;font-size:14px}
  th,td{padding:11px 8px;border-bottom:1px solid #d7e3e3;text-align:right}
  th{white-space:nowrap;color:#486271;background:#f3f7f8}
  td:nth-child(-n+4),th:nth-child(-n+4){text-align:left}
  .index a{display:inline-block;margin:5px 16px 5px 0;max-width:100%}
  @media screen and (max-width:760px){
    body{padding:13px}.route{grid-template-columns:1fr;gap:27px;padding:15px}
    .center:before,.center:after{content:'↓';left:48%;right:auto;transform:none;font-size:26px}
    .center:before{top:-37px}.center:after{top:auto;bottom:-31px}
  }
  @media print{
    body{padding:0}.sheet{break-before:page}.route{padding:12px;print-color-adjust:exact}
    .scroll{overflow:visible}table{font-size:10pt}th,td{padding:5px 3px;white-space:normal}
    tr,.branch{break-inside:avoid}
  }`;
  function groupTable(r){
    const ids=new Map(r.units.map(u=>[u.tag,u.id]));
    const rows=r.groups.map(g=>{
      const links=g.tags.map(tag=>'<a href="#'+ids.get(tag)+'">'+escape(tag)+'</a>').join(' · ');
      return '<tr><td>'+g.number+'</td><td style="white-space:pre-wrap;overflow-wrap:anywhere">'+links+
        '</td><td>'+fmt(g.inKgH)+'</td><td>'+fmt(g.outKgH)+'</td><td>'+sign(g.residualKgH)+'</td><td>'+
        g.status+(g.reasons.length?' · '+g.reasons.join(', '):'')+'</td></tr>';
    }).join('');
    return '<h2>Connected groups</h2><p>Each group counts its own external flows only. Select a tag to inspect it.</p>'+
      '<div class="scroll" role="region" aria-label="Group mass balances" tabindex="0"><table><thead><tr>'+
      '<th>Group</th><th>Equipment</th><th>In kg/h</th><th>Out kg/h</th><th>Δ kg/h</th><th>Check</th>'+
      '</tr></thead><tbody>'+rows+'</tbody></table></div>';
  }
  function book(r,source='Imported CSV') {
    const b=r.boundary;
    return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
      '<title>StreamWalk · Equipment sheets</title><style>'+styles+'</style><body><h1 id="index">StreamWalk</h1>'+
      '<p>'+escape(source)+' · '+r.units.length+' units · '+r.streams.length+' streams · ±'+fmt(r.toleranceKgH)+' kg/h</p>'+
      '<p>Boundary in − out: '+sign(b.residualKgH)+' kg/h · '+b.status+'. Unit checks needing review: '+
      r.units.filter(u=>u.status==='Review').length+'. Unknown: '+r.units.filter(u=>u.status==='Unknown').length+'.</p>'+
      '<p>Steady-state mass check only. A dash means unavailable. Check local residuals even when the overall total closes.</p>'+
      (r.groups.length>1?groupTable(r):'')+
      '<nav class="index">'+r.units.map(u=>'<a href="#'+u.id+'">'+escape(u.tag)+' ('+u.status+')</a>').join('')+'</nav>'+
      r.units.map(u=>sheet(r,u)+'<a href="#index">Back to index</a>').join('')+'</body></html>';
  }
  return {analyze,book,sheet,groupTable,styles,fmt,sign,maxBytes};
})();

if(typeof module!=='undefined' && module.exports){
  module.exports=StreamWalk;
  if(require.main===module){
    try{
      const fs=require('node:fs'),[file,...args]=process.argv.slice(2);
      const opts=new Set(args);
      const tol=args.filter(v=>v.startsWith('--tolerance='));
      if(!file||file.startsWith('--')||opts.size!==args.length||tol.length>1||
          args.some(v=>!['--html','--check'].includes(v)&&!tol.includes(v)))
        throw Error('Usage: node walk.js FILE.csv [--tolerance=0.1] [--html] [--check]');
      const stat=fs.statSync(file);
      if(!stat.isFile()||stat.size>StreamWalk.maxBytes)throw Error('Use a regular CSV file up to 1 MiB.');
      const raw=new TextDecoder('utf8',{fatal:true}).decode(fs.readFileSync(file));
      const result=StreamWalk.analyze(raw,tol[0]?.slice(12)??'0');
      const label=/^(demo|partial|trains)\.csv$/.test(require('node:path').basename(file))?'Example file · treat as synthetic':'Imported CSV';
      process.stdout.write((opts.has('--html')?StreamWalk.book(result,label):JSON.stringify(result,null,2))+'\n');
      if(opts.has('--check')&&[result.boundary,...result.units,...result.groups].some(x=>x.status!=='Within tolerance'))process.exitCode=1;
    }catch(err){console.error(err.message);process.exitCode=2}
  }
}
