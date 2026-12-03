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
let parentWatch=null,parentGpsGeneration=0;
function stopParentGPS(){parentGpsGeneration++;if(parentWatch!==null){navigator.geolocation?.clearWatch(parentWatch);parentWatch=null;}}
function resetView(){stopParentGPS();if(mapResizeObserver){mapResizeObserver.disconnect();mapResizeObserver=null;}mapReady=false;mapLoadFailed=false;pendingMapPoints=null;releaseWakeLock();mapFitted=false;mapTileErrors=0;assignedBus=null;pageToken++;if(pollTimer)clearInterval(pollTimer);pollTimer=null;if(watchId!==null){navigator.geolocation?.clearWatch(watchId);watchId=null;}trackingBus=null;if(map){map.remove();map=null;}mapPins=[];schoolPin=null;parentLocation=null;routeCache=null;routeRequestTime=0;routePending=false;parentLoading=false;managementLoading=false;}
function options(){return CONFIG.activeBuses.map(n=>`<option value="${busName(n)}">${busName(n)}</option>`).join('');}
function pageHeading(title,description){return `<h2 class="page-title">${title}</h2><p class="subtitle">${description}</p>`;}
let mapResizeObserver=null, mapReady=false, mapLoadFailed=false;
function createMarker(coords, emoji, type, title) {
  const el=document.createElement('div');
  el.className='pin '+type;
  el.textContent=emoji;
  if(coords.type==='bus' && document.getElementById('fleet')) { el.classList.add('numbered-bus'); el.textContent=coords.name; el.style.backgroundColor=busColors[Number(coords.name.split(' ')[1])-1]; }
  el.setAttribute('aria-label',title);
  return new maplibregl.Marker({element:el,anchor:'center'})
    .setLngLat([Number(coords.lng),Number(coords.lat)])
    .setPopup(new maplibregl.Popup({offset:22}).setText(title+(coords.place?.label?' · '+coords.place.label:'')))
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
function gate(role){const isDriver=role==='driver';app.innerHTML=`<div class="panel center">${pageHeading(isDriver?'Driver access':'Management access',isDriver?'Enter your PIN to open your assigned bus dashboard.':'Enter your PIN to view the fleet overview.')}<div class="field"><label for="pin">${isDriver?'Driver':'Admin'} PIN</label><input id="pin" type="password" inputmode="numeric" autocomplete="off" maxlength="12" placeholder="Enter PIN"></div><button id="unlock" class="wide">Continue →</button><p id="status" class="status"></p></div>`;const unlock=()=>{if(document.getElementById('pin').value!==(isDriver?CONFIG.driverPin:CONFIG.adminPin)){notify('Incorrect PIN. Try again.','error');return;}management();};document.getElementById('unlock').onclick=unlock;document.getElementById('pin').onkeydown=e=>{if(e.key==='Enter')unlock();};}
function parent(){app.innerHTML=pageHeading('Find your school bus','Your last selected bus is remembered. Allow location access to calculate road distance automatically.')+`<section class="panel"><div class="controls"><div class="field"><label for="bus">Select bus number</label><select id="bus">${options()}</select></div><button id="locate">📍 Refresh My Location</button></div><p id="parentGpsStatus" class="note" aria-live="polite">Requesting your location…</p><details class="reserved"><summary>Or enter pickup coordinates</summary><div class="controls" style="margin-top:12px"><div class="field"><label for="coords">Latitude, longitude</label><input id="coords" placeholder="31.5681, 75.6053"></div><button class="btn-light" id="useCoords">Set location</button></div></details><p id="status" class="status warn">Waiting for live bus location…</p><div class="place-card" aria-live="polite"><span class="label">📍 Current bus location</span><strong id="placeName">Waiting for GPS…</strong><small id="placeDetail"></small></div><div class="metrics"><div class="metric"><span class="label">Road distance</span><strong id="distance">—</strong><small>Along roads</small></div><div class="metric"><span class="label">Estimated travel</span><strong id="eta">—</strong><small>Not live traffic</small></div><div class="metric"><span class="label">Bus speed</span><strong id="speed">—</strong><small id="lastUpdate">No GPS update</small></div></div><div id="map" class="map" role="region" aria-label="School, bus and parent location map"></div><div class="legend"><span>🏫 School</span><span>🚌 Selected bus</span><span>📍 Your location</span></div><p class="note">Your location is not saved by the school backend, but coordinates are sent to the OSRM public demo to calculate road distance. Distance and ETA are estimates.</p></section>`;initMap();
const select=document.getElementById('bus');
try{const saved=localStorage.getItem('amardeep.parent.lastBus');if(CONFIG.activeBuses.map(busName).includes(saved))select.value=saved;}catch{}
select.onchange=()=>{try{localStorage.setItem('amardeep.parent.lastBus',select.value);}catch{}routeCache=null;routeRequestTime=0;mapFitted=false;document.getElementById('distance').textContent='—';document.getElementById('eta').textContent='—';document.getElementById('placeName').textContent='Waiting for GPS…';document.getElementById('placeDetail').textContent='';refreshParent();};
const gpsStatus=document.getElementById('parentGpsStatus');
function setParentPosition(pos){const changed=!parentLocation||kmBetween(parentLocation,pos)>=0.05;if(changed){if(!parentLocation)mapFitted=false;parentLocation=pos;routeCache=null;routeRequestTime=0;refreshParent();}}
function startParentGPS(){stopParentGPS();const token=pageToken,generation=parentGpsGeneration;if(!navigator.geolocation){gpsStatus.textContent='Location unavailable. Enter pickup coordinates manually.';return;}gpsStatus.textContent='Requesting your location…';parentWatch=navigator.geolocation.watchPosition(p=>{if(token!==pageToken||generation!==parentGpsGeneration)return;setParentPosition({lat:p.coords.latitude,lng:p.coords.longitude});gpsStatus.textContent='✓ Your location detected automatically';},e=>{if(token!==pageToken||generation!==parentGpsGeneration)return;gpsStatus.textContent=(e.code===1?'Location permission denied. Enable location access in your browser.':'Unable to obtain location. Please retry.')+' You can also enter pickup coordinates.';if(e.code===1)stopParentGPS();},{enableHighAccuracy:true,timeout:15000,maximumAge:10000});}
document.getElementById('locate').onclick=startParentGPS;
document.getElementById('useCoords').onclick=()=>{const raw=document.getElementById('coords').value.split(',');const input=raw.map(x=>Number(x.trim()));if(input.length!==2||raw.some(x=>!x.trim())||!validCoord({lat:input[0],lng:input[1]}))return notify('Please enter valid latitude, longitude.','error');stopParentGPS();parentLocation={lat:input[0],lng:input[1]};routeCache=null;routeRequestTime=0;mapFitted=false;gpsStatus.textContent='✓ Manual pickup location selected';refreshParent();};
refreshParent();pollTimer=setInterval(refreshParent,5000);startParentGPS();}

async function refreshParent(){if(parentLoading)return;parentLoading=true;const token=pageToken;try{const busId=document.getElementById('bus')?.value;if(!busId)return;const rows=await api('/api/locations');if(token!==pageToken||!document.getElementById('distance')||document.getElementById('bus')?.value!==busId)return;const bus=rows.find(b=>b.bus===busId);const isLive=fresh(bus);const place=bus?.place;document.getElementById('placeName').textContent=place?.label?(isLive?place.label:'Last seen: '+place.label):isLive?'Place name unavailable':bus?'Last GPS location has no place name':'No recent bus location';document.getElementById('placeDetail').textContent=place?[place.road,place.source,isLive?'Approximate location':'Updated '+timeText(bus.timestamp)].filter(Boolean).join(' · '):isLive?'GPS marker is available on the map.':'';const points=[];if(isLive)points.push({...bus,type:'bus',name:busId});if(parentLocation)points.push({...parentLocation,type:'parent',name:'Your location'});setMapPins(points);document.getElementById('speed').textContent=isLive?fmtSpeed(bus.speed):'—';document.getElementById('lastUpdate').textContent=isLive?'Updated '+timeText(bus.timestamp):'No recent GPS';if(!isLive||!parentLocation){document.getElementById('distance').textContent='—';document.getElementById('eta').textContent='—';routeCache=null;routeRequestTime=0;notify(!isLive?`${busId} is offline or has not updated recently.`:'Waiting for your location. Allow GPS access or enter pickup coordinates.','warn');return;}const key=busId+':'+parentLocation.lat.toFixed(5)+','+parentLocation.lng.toFixed(5);if(routeCache?.key!==key){routeCache=null;routeRequestTime=0;}if(!routePending&&Date.now()-routeRequestTime>=30000){routePending=true;routeRequestTime=Date.now();try{const result=await roadRoute(bus,parentLocation);if(token!==pageToken||document.getElementById('bus')?.value!==busId||!parentLocation||key!==busId+':'+parentLocation.lat.toFixed(5)+','+parentLocation.lng.toFixed(5))return;routeCache={...result,key};}catch(e){routeCache=null;notify('Road routing unavailable right now. Please retry shortly.','warn');}finally{routePending=false;}}if(token!==pageToken)return;if(routeCache?.key===key){document.getElementById('distance').textContent=routeCache.km.toFixed(1)+' km';document.getElementById('eta').textContent=routeCache.minutes+' min';notify(`${busId} is online. Road estimate updates about every 30 seconds.`);}else{document.getElementById('distance').textContent='—';document.getElementById('eta').textContent='—';}}catch(e){if(token===pageToken)notify('Unable to load bus status: '+e.message,'error');}finally{parentLoading=false;}}
const busColors=['#2563eb','#15803d','#c2410c','#9333ea','#be123c','#0e7490'];
const safeText=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function management(){app.innerHTML=pageHeading('Fleet overview','Monitor the six active buses and their latest reported locations.')+`<section class="panel"><div class="section-heading"><h2>Live fleet</h2><span class="pill">6 active buses</span></div><p id="status" class="status">Loading bus status…</p><div class="metrics"><div class="metric"><span class="label">Online</span><strong id="online">0</strong></div><div class="metric"><span class="label">Moving</span><strong id="moving">0</strong></div><div class="metric"><span class="label">Offline</span><strong id="offline">6</strong></div></div><div id="map" class="map" role="region" aria-label="School and active buses map"></div><div class="legend"><span>🏫 School campus</span>${CONFIG.activeBuses.map(n=>`<span style="color:${busColors[n-1]};font-weight:bold">● Bus ${n}</span>`).join('')}<button id="fitFleet" class="btn-light">Show all buses</button></div></section><section class="panel"><h2>Bus status</h2><div class="fleet" id="fleet"></div><details class="reserved"><summary>Reserved buses (7–10) · Not in use</summary><p class="note">Bus 7, Bus 8, Bus 9 and Bus 10 remain supported by the backend but are hidden from driver and parent selection.</p></details><p class="note">Distance from school is straight-line distance for fleet monitoring. ETA to campus is not shown because reliable road-routing requests for every bus would exceed a light-use demo.</p></section>`;initMap();document.getElementById("fitFleet").onclick=()=>{mapFitted=false;setMapPins(pendingMapPoints||[]);};document.getElementById("fleet").onclick=e=>{const b=e.target.closest("[data-locate]");if(!b||!map||!mapReady)return;const point=(pendingMapPoints||[]).find(p=>p.name===b.dataset.locate);if(point){mapFitted=true;map.flyTo({center:[Number(point.lng),Number(point.lat)],zoom:16});document.getElementById("map").scrollIntoView({behavior:"smooth",block:"center"});}};refreshManagement();pollTimer=setInterval(refreshManagement,5000);}
async function refreshManagement(){if(managementLoading)return;managementLoading=true;const token=pageToken;try{const rows=await api('/api/locations');if(token!==pageToken||!document.getElementById('fleet'))return;let online=0,moving=0;const points=[];document.getElementById('fleet').innerHTML=CONFIG.activeBuses.map(n=>{const name=busName(n),bus=rows.find(x=>x.bus===name),isLive=fresh(bus);if(isLive){online++;if(bus.speed>=3)moving++;points.push({...bus,type:'bus',name});}const label=!isLive?'Offline':bus.speed>=3?'Moving':'Stopped';const schoolKm=isLive?kmBetween(bus,CONFIG.school).toFixed(1)+' km':'—';return `<article class="bus-card"><div class="top"><h3 style="color:${busColors[n-1]}">● ${name}</h3><span class="pill ${isLive?'':'offline'}">${label}</span></div><div class="place-card"><span class="label">${isLive?'Current location':'Last known location'}</span><strong>${safeText(bus?.place?.label||(bus?'Place name unavailable':'No GPS received'))}</strong><small>${safeText(bus?.place?.road||'')}</small></div><p>Speed: <strong>${isLive?fmtSpeed(bus.speed):'—'}</strong></p><p>From school: <strong>${schoolKm}</strong></p><p>Last update: ${bus?timeText(bus.timestamp):'—'}</p><button class="btn-light" data-locate="${name}" ${isLive?'':'disabled'}>Locate on Map</button></article>`;}).join('');document.getElementById('online').textContent=online;document.getElementById('moving').textContent=moving;document.getElementById('offline').textContent=6-online;setMapPins(points);notify(`Showing ${online} online bus${online===1?'':'es'} · Updates every 5 seconds.`);}catch(e){if(token===pageToken)notify('Unable to load fleet: '+e.message,'error');}finally{managementLoading=false;}}
function route(){resetView();const page=location.hash.replace(/^#\/?/,'')||'parent';document.querySelectorAll('.tabs a').forEach(a=>a.setAttribute('aria-current',a.dataset.page===page?'page':'false'));if(page==='parent')parent();else if(page==='management')gate('management');else location.hash='/parent';}
window.addEventListener('hashchange',route);route();