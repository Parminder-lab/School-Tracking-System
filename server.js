// Compatibility backend for the existing Render service. PROTOTYPE ONLY.
// WARNING: No authentication. Do not use for real student transportation data.
const http=require('node:http');
const locations=new Map();
const allowed=new Set(Array.from({length:10},(_,i)=>`Bus ${i+1}`));
const PORT=process.env.PORT||3000;

// Optional Geoapify reverse geocoding. Set GEOAPIFY_API_KEY in Render.
// Only bus coordinates are sent; no parent coordinates or identifiers.
const key=process.env.GEOAPIFY_API_KEY;
const names=new Map(), pending=new Set();
let nextLookup=0;
const school={lat:31.56812830756984,lng:75.60527693091984};
function meters(a,b){const r=Math.PI/180;const h=Math.sin((a.lat-b.lat)*r/2)**2+Math.cos(a.lat*r)*Math.cos(b.lat*r)*Math.sin((a.lng-b.lng)*r/2)**2;return 12742000*Math.asin(Math.sqrt(Math.min(1,h)));}
function placeFor(p){
 if(meters(p,school)<=100)return {label:'Near Amardeep School',source:'school proximity'};
 const n=names.get(p.bus);
 if(n && meters(n,p)<=150 && Date.now()-n.at<300000)return n.place;
 return null;
}
async function lookup(p){
 if(!key||placeFor(p)||pending.has(p.bus)||Date.now()<nextLookup)return;
 nextLookup=Date.now()+10000;pending.add(p.bus);
 try{
 const u=new URL('https://api.geoapify.com/v1/geocode/reverse');
 u.search=new URLSearchParams({lat:String(p.lat),lon:String(p.lng),apiKey:key,lang:'en',limit:'1'});
 const res=await fetch(u,{signal:AbortSignal.timeout(8000)});if(!res.ok)throw Error('Geocoder unavailable');
 const a=(await res.json()).features?.[0]?.properties;if(!a)return;
 const locality=a.village||a.hamlet||a.suburb||a.town||a.city||a.county||'';
 const road=a.street||'';
 const label=locality?'Near '+locality:road?'Near '+road:'';
 if(label && locations.has(p.bus))names.set(p.bus,{lat:p.lat,lng:p.lng,at:Date.now(),place:{label,road:locality?road:'',source:'Geoapify / OpenStreetMap'}});
 }catch{ /* GPS updates continue even if geocoding fails. */ }finally{pending.delete(p.bus);}
}

function reply(res,code,body){res.writeHead(code,{'Content-Type':'application/json','Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET,POST,DELETE,OPTIONS','Access-Control-Allow-Headers':'Content-Type','Cache-Control':'no-store'});res.end(JSON.stringify(body));}
http.createServer((req,res)=>{const path=new URL(req.url,'http://localhost').pathname;if(req.method==='OPTIONS')return reply(res,200,{ok:true});if(req.method==='GET'&&path==='/api/health')return reply(res,200,{ok:true});if(req.method==='GET'&&path==='/api/locations')return reply(res,200,[...locations.values()].map(p=>({...p,place:placeFor(p)})));if(req.method==='POST'&&path==='/api/location'){let body='',tooBig=false;req.on('data',chunk=>{body+=chunk;if(body.length>4096){tooBig=true;req.destroy();}});req.on('end',()=>{if(tooBig)return;try{const p=JSON.parse(body);if(!allowed.has(p.bus)||typeof p.lat!=='number'||typeof p.lng!=='number'||!Number.isFinite(p.lat)||!Number.isFinite(p.lng)||Math.abs(p.lat)>90||Math.abs(p.lng)>180||typeof p.speed!=='number'||!Number.isFinite(p.speed)||p.speed<0||p.speed>250)return reply(res,400,{error:'Invalid GPS payload'});locations.set(p.bus,{bus:p.bus,lat:p.lat,lng:p.lng,speed:p.speed,timestamp:new Date().toISOString()});void lookup(locations.get(p.bus));return reply(res,200,{ok:true});}catch{return reply(res,400,{error:'Invalid JSON'});}});return;}if(req.method==='DELETE'&&path.startsWith('/api/location/')){const bus=decodeURIComponent(path.slice('/api/location/'.length));if(!allowed.has(bus))return reply(res,404,{error:'Unknown bus'});locations.delete(bus);names.delete(bus);return reply(res,200,{ok:true});}return reply(res,404,{error:'Not found'});}).listen(PORT,()=>console.log(`Amardeep demo GPS API listening on ${PORT}`));
