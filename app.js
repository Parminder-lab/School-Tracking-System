'use strict';
// Prototype only: client-side PINs are NOT authentication. Do not use for real school routes.
const CONFIG={api:'https://amardeep-bus-api.onrender.com',school:{lat:31.56812830756984,lng:75.60527693091984},activeBuses:[1,2,3,4,5,6],reservedBuses:[7,8,9,10],driverPin:'1234',adminPin:'4321',staleMs:60000};
const app=document.getElementById('app');
let pageToken=0,watchId=null,pollTimer=null,map=null,mapPins=[],schoolPin=null,parentLocation=null,routeCache=null,routeRequestTime=0,routePending=false,parentLoading=false,managementLoading=false,trackingBus=null,lastDriverSent=0,assignedBus=null,wakeLock=null,mapFitted=false,mapTileErrors=0;
const busName=n=>`Bus ${n}`;
const fmtSpeed=n=>`${Math.round(Number(n)||0)} km/h`;
const kmBetween=(a,b)=>{const r=Math.PI/180,dLat=(b.lat-a.lat)*r,dLon=(b.lng-a.lng)*r,v=Math.sin(dLat/2)**2+Math.cos(a.lat*r)*Math.cos(b.lat*r)*Math.sin(dLon/2)**2;return 12742*Math.atan2(Math.sqrt(v),Math.sqrt(1-v));};
const validCoord=p=>p&&Number.isFinite(Number(p.lat))&&Number.isFinite(Number(p.lng))&&Math.abs(Number(p.lat))<=90&&Math.abs(Number(p.lng))<=180;
const fresh=b=>validCoord(b)&&Number.isFinite(Date.parse(b.timestamp))&&Date.now()-Date.parse(b.timestamp)>=0&&Date.now()-Date.parse(b.timestamp)<CONFIG.staleMs;
const timeText=ts=>ts?new Date(ts).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}):'—';
function notify(message,kind=''){const e=document.getElementById('status');if(e){e.textContent=message;e.className='status '+kind;}}
async function api(path,options={}){const controller=new AbortController();const t=setTimeout(()=>controller.abort(),12000);try{const res=await fetch(CONFIG.api+path,{...options,signal:controller.signal});if(!res.ok)throw new Error('Server error ('+res.status+'). Please retry.');return await res.json();}catch(e){if(e.name==='AbortError')throw Error('Server is taking too long. Please retry.');throw e;}finally{clearTimeout(t);}}
async function roadRoute(bus,parent){const c=`${bus.lng},${bus.lat};${parent.lng},${parent.lat}`;const controller=new AbortController(),t=setTimeout(()=>controller.abort(),12000);try{const response=await fetch(`https://router.project-osrm.org/route/v1/driving/${c}?overview=false&steps=false`,{signal:controller.signal});if(!response.ok)throw Error('Road estimate is temporarily unavailable.');const json=await response.json();if(json.code!=='Ok'||!json.routes?.length)throw Error('No road route found.');return {km:json.routes[0].distance/1000,minutes:Math.ceil(json.routes[0].duration/60)};}finally{clearTimeout(t);}}
async function releaseWakeLock(){try{await wakeLock?.release();}catch{}wakeLock=null;}
async function requestWakeLock(){if(!trackingBus||!('wakeLock' in navigator))return;try{wakeLock=await navigator.wakeLock.request('screen');}catch{}}
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&trackingBus){requestWakeLock();notify('Tracking page active. Checking GPS updates…','warn');}});
function resetView(){if(mapResizeObserver){mapResizeObserver.disconnect();mapResizeObserver=null;}mapReady=false;mapLoadFailed=false;pendingMapPoints=null;releaseWakeLock();mapFitted=false;mapTileErrors=0;assignedBus=null;pageToken++;if(pollTimer)clearInterval(pollTimer);pollTimer=null;if(watchId!==null){navigator.geolocation?.clearWatch(watchId);watchId=null;}trackingBus=null;if(map){map.remove();map=null;}mapPins=[];schoolPin=null;parentLocation=null;routeCache=null;routeRequestTime=0;routePending=false;parentLoading=false;managementLoading=false;}
function options(){return CONFIG.activeBuses.map(n=>`<option value="${busName(n)}">${busName(n)}</option>`).join('');}
function pageHeading(title,description){return `<h2 class="page-title">${title}</h2><p class="subtitle">${description}</p>`;}
let mapResizeObserver=null, mapReady=false, mapLoadFailed=false;
function createMarker(coords, emoji, type, title) {
  const el=document.createElement('div');
  el.className='pin '+type;
  el.textContent=emoji;
  el.setAttribute('aria-label',title);
  return new maplibregl.Marker({element:el,anchor:'center'})
    .setLngLat([Number(coords.lng),Number(coords.lat)])
    .setPopup(new maplibregl.Popup({offset:22}).setText(title))
    .addTo(map);
}
function initMap(){
  mapReady=false;mapLoadFailed=false;
  if(typeof maplibregl==='undefined'){
    notify('Map library could not load. Check your internet connection.','error');return;
  }
  try{
    map=new maplibregl.Map({
      container:'map',
      style:'https://tiles.openfreemap.org/styles/liberty',
      center:[CONFIG.school.lng,CONFIG.school.lat],zoom:13,
      attributionControl:true
    });
    map.addControl(new maplibregl.NavigationControl({showCompass:false}),'top-right');
    map.on('load',()=>{
      mapReady=true;
      schoolPin=createMarker(CONFIG.school,'🏫','school','Amardeep Public Senior Secondary School');
      // Map markers may arrive before the vector style has loaded.
      if(pendingMapPoints) setMapPins(pendingMapPoints);
      map.resize();
    });
    map.on('error',e=>{
      if(!mapLoadFailed){
        mapLoadFailed=true;
        notify('Map could not load some resources. Check network access to tiles.openfreemap.org.','warn');
      }
      console.warn('OpenFreeMap resource error',e.error||e);
    });
    const container=document.getElementById('map');
    if('ResizeObserver' in window){
      mapResizeObserver=new ResizeObserver(()=>map?.resize());
      mapResizeObserver.observe(container);
    }
    requestAnimationFrame(()=>map?.resize());
    setTimeout(()=>map?.resize(),500);
  }catch(e){notify('Map initialization failed: '+e.message,'error');}
}
let pendingMapPoints=null;
function setMapPins(points){
  pendingMapPoints=points;
  if(!map||!mapReady)return;
  mapPins.forEach(m=>m.remove());
  mapPins=points.filter(validCoord).map(p=>createMarker(p,p.type==='parent'?'📍':'🚌',p.type||'bus',p.name));
  const locations=[CONFIG.school,...points.filter(validCoord)];
  if(!mapFitted){
    if(locations.length>1){
      const bounds=new maplibregl.LngLatBounds();
      locations.forEach(p=>bounds.extend([Number(p.lng),Number(p.lat)]));
      map.fitBounds(bounds,{padding:45,maxZoom:15,duration:0});
    }else map.jumpTo({center:[CONFIG.school.lng,CONFIG.school.lat],zoom:14});
    mapFitted=true;
  }
}
function gate(role){const isDriver=role==='driver';app.innerHTML=`<div class="panel center">${pageHeading(isDriver?'Driver access':'Management access',isDriver?'Enter your PIN to open your assigned bus dashboard.':'Enter your PIN to view the fleet overview.')}<div class="field"><label for="pin">${isDriver?'Driver':'Admin'} PIN</label><input id="pin" type="password" inputmode="numeric" autocomplete="off" maxlength="12" placeholder="Enter PIN"></div><button id="unlock" class="wide">Continue →</button><p id="status" class="status"></p></div>`;const unlock=()=>{if(document.getElementById('pin').value!==(isDriver?CONFIG.driverPin:CONFIG.adminPin)){notify('Incorrect PIN. Try again.','error');return;}isDriver?driver(assignedBus):management();};document.getElementById('unlock').onclick=unlock;document.getElementById('pin').onkeydown=e=>{if(e.key==='Enter')unlock();};}
function driver(busNumber){const fixed=Number.isInteger(busNumber)&&CONFIG.activeBuses.includes(busNumber);app.innerHTML=pageHeading('Driver dashboard',fixed?`Assigned vehicle: Bus ${busNumber}. Start sharing GPS when your route begins.`:'Open your assigned driver link to begin tracking.')+`<section class="panel">${fixed?`<div class="assigned-bus">🚌 <strong>Bus ${busNumber}</strong><span>Assigned bus</span></div><input type="hidden" id="bus" value="Bus ${busNumber}">`:'<p class="status warn">Please use the unique link provided by school management for your bus.</p>'}<div class="driver-state" style="margin:18px 0"><span id="signal" class="signal"></span><strong id="driverState">Tracking is OFF</strong></div><button id="start" class="wide btn-gold">▶ Start Route Tracking</button><button id="stop" class="wide btn-danger hidden" style="margin-top:10px">■ Stop Tracking</button><p id="status" class="status warn">Checking GPS permission…</p><div class="metrics"><div class="metric"><span class="label">Current speed</span><strong id="speed">—</strong></div><div class="metric"><span class="label">Last GPS update</span><strong id="updated">—</strong></div></div><div class="hint">📱 Keep this page open and your phone location enabled. Mobile browsers may pause GPS when locked or in the background. Do not operate your phone while driving.</div></section>`;document.getElementById('start').onclick=startDriver;document.getElementById('start').disabled=!fixed;document.getElementById('stop').onclick=stopDriver;if(!navigator.geolocation){notify('This device does not support GPS.','error');return;}navigator.geolocation.getCurrentPosition(()=>notify('GPS is ready. Tap Start Route Tracking.'),e=>notify('Location permission: '+e.message,'warn'),{enableHighAccuracy:true,timeout:15000});}
function setDriverUI(on){document.getElementById('start')?.classList.toggle('hidden',on);document.getElementById('stop')?.classList.toggle('hidden',!on);document.getElementById('signal')?.classList.toggle('on',on);const e=document.getElementById('driverState');if(e)e.textContent=on?'Tracking is ON':'Tracking is OFF';const s=document.getElementById('bus');if(s)s.disabled=on;}
function startDriver(){if(watchId!==null)return;const token=pageToken;trackingBus=document.getElementById('bus').value;lastDriverSent=0;setDriverUI(true);requestWakeLock();notify('Starting GPS tracking…');watchId=navigator.geolocation.watchPosition(async position=>{if(token!==pageToken||!trackingBus)return;const now=Date.now();if(now-lastDriverSent<4000)return;lastDriverSent=now;const bus=trackingBus;const record={bus,lat:position.coords.latitude,lng:position.coords.longitude,speed:Math.max(0,(position.coords.speed||0)*3.6),timestamp:new Date().toISOString()};document.getElementById('speed').textContent=fmtSpeed(record.speed);try{await api('/api/location',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(record)});if(token===pageToken&&trackingBus===bus){document.getElementById('updated').textContent=timeText(record.timestamp);notify(`${bus} is sharing its location.`, '');}}catch(e){if(token===pageToken)notify('GPS obtained, but upload failed: '+e.message,'error');}},e=>{if(token===pageToken)notify('GPS error: '+e.message,'error');},{enableHighAccuracy:true,maximumAge:2000,timeout:20000});}
async function stopDriver(){const bus=trackingBus;if(watchId!==null)navigator.geolocation.clearWatch(watchId);watchId=null;trackingBus=null;releaseWakeLock();setDriverUI(false);notify('Stopping tracking…');try{await api('/api/location/'+encodeURIComponent(bus),{method:'DELETE'});notify('Tracking stopped. Bus is offline.');}catch(e){notify('Tracking stopped on this phone, but server may still show a stale location: '+e.message,'warn');}}
function parent(){app.innerHTML=pageHeading('Find your school bus','Select your child’s bus and share your location to check the road distance.')+`<section class="panel"><div class="controls"><div class="field"><label for="bus">Select bus number</label><select id="bus">${options()}</select></div><button id="locate">📍 Use My Location</button></div><details class="reserved"><summary>Or enter pickup coordinates</summary><div class="controls" style="margin-top:12px"><div class="field"><label for="coords">Latitude, longitude</label><input id="coords" placeholder="31.5681, 75.6053"></div><button class="btn-light" id="useCoords">Set location</button></div></details><p id="status" class="status warn">Waiting for live bus location…</p><div class="metrics"><div class="metric"><span class="label">Road distance</span><strong id="distance">—</strong><small>Along roads</small></div><div class="metric"><span class="label">Estimated travel</span><strong id="eta">—</strong><small>Not live traffic</small></div><div class="metric"><span class="label">Bus speed</span><strong id="speed">—</strong><small id="lastUpdate">No GPS update</small></div></div><div id="map" class="map" role="region" aria-label="School, bus and parent location map"></div><div class="legend"><span>🏫 School</span><span>🚌 Selected bus</span><span>📍 Your location</span></div><p class="note">Your location is not saved by the school backend, but coordinates are sent to the OSRM public demo to calculate road distance. Distance and ETA are estimates.</p></section>`;initMap();document.getElementById('bus').onchange=()=>{routeCache=null;routeRequestTime=0;refreshParent();};document.getElementById('locate').onclick=()=>{if(!navigator.geolocation)return notify('GPS is not available on this device.','error');notify('Requesting your location…');navigator.geolocation.getCurrentPosition(p=>{parentLocation={lat:p.coords.latitude,lng:p.coords.longitude};routeCache=null;routeRequestTime=0;refreshParent();},e=>notify('Location error: '+e.message,'warn'),{enableHighAccuracy:true,timeout:15000});};document.getElementById('useCoords').onclick=()=>{const input=document.getElementById('coords').value.split(',').map(x=>Number(x.trim()));if(input.length!==2||!validCoord({lat:input[0],lng:input[1]}))return notify('Please enter valid latitude, longitude.','error');parentLocation={lat:input[0],lng:input[1]};routeCache=null;routeRequestTime=0;refreshParent();};refreshParent();pollTimer=setInterval(refreshParent,5000);}
async function refreshParent(){if(parentLoading)return;parentLoading=true;const token=pageToken;try{const busId=document.getElementById('bus')?.value;if(!busId)return;const rows=await api('/api/locations');if(token!==pageToken||!document.getElementById('distance'))return;const bus=rows.find(b=>b.bus===busId);const isLive=fresh(bus);const points=[];if(isLive)points.push({...bus,type:'bus',name:busId});if(parentLocation)points.push({...parentLocation,type:'parent',name:'Your location'});setMapPins(points);document.getElementById('speed').textContent=isLive?fmtSpeed(bus.speed):'—';document.getElementById('lastUpdate').textContent=isLive?'Updated '+timeText(bus.timestamp):'No recent GPS';if(!isLive||!parentLocation){document.getElementById('distance').textContent='—';document.getElementById('eta').textContent='—';routeCache=null;routeRequestTime=0;notify(!isLive?`${busId} is offline or has not updated recently.`:'Tap “Use My Location” to calculate road distance.','warn');return;}const key=busId+':'+parentLocation.lat.toFixed(5)+','+parentLocation.lng.toFixed(5);if(routeCache?.key!==key){routeCache=null;routeRequestTime=0;}if(!routePending&&Date.now()-routeRequestTime>=30000){routePending=true;routeRequestTime=Date.now();try{const result=await roadRoute(bus,parentLocation);if(token!==pageToken||document.getElementById('bus')?.value!==busId)return;routeCache={...result,key};}catch(e){routeCache=null;notify('Road routing unavailable right now. Please retry shortly.','warn');}finally{routePending=false;}}if(token!==pageToken)return;if(routeCache?.key===key){document.getElementById('distance').textContent=routeCache.km.toFixed(1)+' km';document.getElementById('eta').textContent=routeCache.minutes+' min';notify(`${busId} is online. Road estimate updates about every 30 seconds.`);}else{document.getElementById('distance').textContent='—';document.getElementById('eta').textContent='—';}}catch(e){if(token===pageToken)notify('Unable to load bus status: '+e.message,'error');}finally{parentLoading=false;}}
function management(){app.innerHTML=pageHeading('Fleet overview','Monitor the six active buses and their latest reported locations.')+`<section class="panel"><div class="section-heading"><h2>Live fleet</h2><span class="pill">6 active buses</span></div><p id="status" class="status">Loading bus status…</p><div class="metrics"><div class="metric"><span class="label">Online</span><strong id="online">0</strong></div><div class="metric"><span class="label">Moving</span><strong id="moving">0</strong></div><div class="metric"><span class="label">Offline</span><strong id="offline">6</strong></div></div><div id="map" class="map" role="region" aria-label="School and active buses map"></div><div class="legend"><span>🏫 School campus</span><span>🚌 Active buses</span></div></section><section class="panel"><h2>Bus status</h2><div class="fleet" id="fleet"></div><details class="reserved"><summary>Reserved buses (7–10) · Not in use</summary><p class="note">Bus 7, Bus 8, Bus 9 and Bus 10 remain supported by the backend but are hidden from driver and parent selection.</p></details><p class="note">Distance from school is straight-line distance for fleet monitoring. ETA to campus is not shown because reliable road-routing requests for every bus would exceed a light-use demo.</p></section>`;initMap();refreshManagement();pollTimer=setInterval(refreshManagement,5000);}
async function refreshManagement(){if(managementLoading)return;managementLoading=true;const token=pageToken;try{const rows=await api('/api/locations');if(token!==pageToken||!document.getElementById('fleet'))return;let online=0,moving=0;const points=[];document.getElementById('fleet').innerHTML=CONFIG.activeBuses.map(n=>{const name=busName(n),bus=rows.find(x=>x.bus===name),isLive=fresh(bus);if(isLive){online++;if(bus.speed>=3)moving++;points.push({...bus,type:'bus',name});}const label=!isLive?'Offline':bus.speed>=3?'Moving':'Stopped';const schoolKm=isLive?kmBetween(bus,CONFIG.school).toFixed(1)+' km':'—';return `<article class="bus-card"><div class="top"><h3>🚌 ${name}</h3><span class="pill ${isLive?'':'offline'}">${label}</span></div><p>Speed: <strong>${isLive?fmtSpeed(bus.speed):'—'}</strong></p><p>From school: <strong>${schoolKm}</strong></p><p>Last update: ${bus?timeText(bus.timestamp):'—'}</p></article>`;}).join('');document.getElementById('online').textContent=online;document.getElementById('moving').textContent=moving;document.getElementById('offline').textContent=6-online;setMapPins(points);notify(`Showing ${online} online bus${online===1?'':'es'} · Updates every 5 seconds.`);}catch(e){if(token===pageToken)notify('Unable to load fleet: '+e.message,'error');}finally{managementLoading=false;}}
function route(){resetView();const page=location.hash.replace(/^#\/?/,'')||'parent';const match=page.match(/^driver\/([1-6])$/);if(match)assignedBus=Number(match[1]);document.querySelector('.tabs a[data-page=driver]').hidden=page==='parent';document.querySelectorAll('.tabs a').forEach(a=>a.setAttribute('aria-current',a.dataset.page===(match?'driver':page)?'page':'false'));if(page==='parent')parent();else if(match)gate('driver');else if(page==='driver')driver();else if(page==='management')gate('management');else location.hash='/parent';}
window.addEventListener('hashchange',route);route();
