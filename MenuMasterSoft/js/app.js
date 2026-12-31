
"use strict";
/* ============ datos del restaurante seleccionado ============ */
var MENU = [];
var CATS = [];
var dishById = {};
var RESTAURANT = null;
var RESTAURANTS = {};
var BASE_MENU = [];
var restaurantDataUrl = new URL("../../api/restaurants.php", document.currentScript.src).href;
var ordersApiUrl = new URL("../../api/orders.php", document.currentScript.src).href;
var orderStatusApiUrl = new URL("../../api/order-status.php", document.currentScript.src).href;
var actionsApiUrl = new URL("../../api/actions.php", document.currentScript.src).href;
var staffAuthApiUrl = new URL("../../api/staff-auth.php", document.currentScript.src).href;
var tableSessionApiUrl = new URL("../../api/table-session.php", document.currentScript.src).href;
var menuImportApiUrl = new URL("../../api/menu-import.php", document.currentScript.src).href;
var restaurantAssetsUrl = new URL("../", document.currentScript.src).href;
var menuMasterLogoUrl = new URL("assets/logo.jpg", restaurantAssetsUrl).href;
var publicBaseUrl = "";
var staffAuthenticated = false;
var staffAccessType = "none";
var staffCsrfToken = "";
var staffLoginError = "";
var staffLoginVisibleKey = "";
var dedicatedWaiterPanel = false;
var restaurantSyncTimer = null;
var restaurantSyncing = false;
var lastLocalWriteAt = 0;
var localWritesInFlight = 0;
var lastRestaurantSnapshot = "";
var orderAlertStates = null;
var alertAudioContext = null;
var soundAlertsEnabled = false;
var restaurantLeafletMap = null;
var restaurantLeafletMarkers = [];

function saveOrderToServer(order, localOrder){
  lastLocalWriteAt=Date.now();
  localWritesInFlight+=1;
  if(order.source==="cliente") order.tableToken=getTableSessionToken(order.tableNumber);
  var headers={"Content-Type":"application/json"};
  if(order.source==="camarero" && staffCsrfToken) headers["X-CSRF-Token"]=staffCsrfToken;
  return fetch(ordersApiUrl,{
    method:"POST",
    headers:headers,
    body:JSON.stringify(order)
  }).then(function(response){
    return response.json().then(function(data){
      if(!response.ok){
        var error=new Error(data.error||"No se pudo guardar el pedido.");
        error.status=response.status;
        throw error;
      }
      return data;
    });
  }).then(function(data){
    localOrder.id=data.order.id;
    render();
  }).catch(function(error){
    if(error.status===403 && order.source==="cliente"){
      clearTableSessionToken(order.tableNumber,error.message);
    }
    toast(error.message);
    console.error(error);
  }).finally(function(){
    localWritesInFlight-=1;
    lastLocalWriteAt=Date.now();
  });
}

function saveOrderStatusToServer(order, previousStatus){
  lastLocalWriteAt=Date.now();
  localWritesInFlight+=1;
  var headers={"Content-Type":"application/json"};
  if(staffCsrfToken) headers["X-CSRF-Token"]=staffCsrfToken;
  return fetch(orderStatusApiUrl,{
    method:"POST",
    headers:headers,
    body:JSON.stringify({restaurantId:RESTAURANT.id,orderId:order.id,status:order.status})
  }).then(function(response){
    return response.json().then(function(data){
      if(!response.ok)throw new Error(data.error||"No se pudo actualizar el estado del pedido.");
      return data;
    });
  }).catch(function(error){
    order.status=previousStatus;
    render();
    toast(error.message);
    console.error(error);
  }).finally(function(){
    localWritesInFlight-=1;
    lastLocalWriteAt=Date.now();
  });
}

function saveDemoAction(action){
  lastLocalWriteAt=Date.now();
  localWritesInFlight+=1;
  var payload=Object.assign({restaurantId:RESTAURANT.id},action);
  if((action.action==="request_bill" || action.action==="pay_table")
    && !action.releaseTable && !payload.tableToken) {
    payload.tableToken=getTableSessionToken(action.tableNumber);
  }
  var headers={"Content-Type":"application/json"};
  if(staffCsrfToken) headers["X-CSRF-Token"]=staffCsrfToken;
  return fetch(actionsApiUrl,{
    method:"POST",
    headers:headers,
    body:JSON.stringify(payload)
  }).then(function(response){
    return response.json().then(function(data){
      if(!response.ok){
        var error=new Error(data.error||"No se pudo guardar el cambio.");
        error.status=response.status;
        throw error;
      }
      return data;
    });
  }).catch(function(error){
    if(error.status===403 && payload.tableToken){
      clearTableSessionToken(action.tableNumber,error.message);
    }
    toast(error.message);
    console.error(error);
  }).finally(function(){
    localWritesInFlight-=1;
    lastLocalWriteAt=Date.now();
  });
}

function hasActiveEditor(){
  var active=document.activeElement;
  return active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName);
}

function detectOrderSoundEvents(restaurant){
  if(!staffAuthenticated || (S.role!=="cocina" && S.role!=="camarero")) return null;
  var current={};
  (restaurant.demo.orders||[]).forEach(function(order){
    current[order.id]=order.status;
  });
  if(orderAlertStates===null){
    orderAlertStates=current;
    return null;
  }

  var count=0;
  Object.keys(current).forEach(function(id){
    if(S.role==="cocina" && !Object.prototype.hasOwnProperty.call(orderAlertStates,id)) count+=1;
    if(S.role==="camarero" && current[id]==="listo" && orderAlertStates[id]!=="listo") count+=1;
  });
  orderAlertStates=current;
  return count?{role:S.role,count:count}:null;
}

function playAlertSound(kind){
  if(!soundAlertsEnabled || !alertAudioContext || alertAudioContext.state!=="running") return;
  var patterns={
    cocina:[880,660],
    camarero:[660,880,1046],
    test:[660,880]
  };
  var context=alertAudioContext;
  var start=context.currentTime;
  (patterns[kind]||patterns.test).forEach(function(frequency,index){
    var oscillator=context.createOscillator();
    var gain=context.createGain();
    var noteStart=start+index*0.17;
    oscillator.type="sine";
    oscillator.frequency.setValueAtTime(frequency,noteStart);
    gain.gain.setValueAtTime(0.0001,noteStart);
    gain.gain.exponentialRampToValueAtTime(0.18,noteStart+0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001,noteStart+0.13);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(noteStart);
    oscillator.stop(noteStart+0.14);
  });
}

function enableSoundAlerts(){
  var AudioContextType=window.AudioContext||window.webkitAudioContext;
  if(!AudioContextType){
    toast("Este navegador no admite alertas sonoras.");
    return;
  }
  try{
    if(!alertAudioContext) alertAudioContext=new AudioContextType();
    alertAudioContext.resume().then(function(){
      soundAlertsEnabled=true;
      render();
      playAlertSound("test");
      toast("Alertas sonoras activadas.");
    }).catch(function(error){
      toast("No se pudieron activar las alertas sonoras.");
      console.error(error);
    });
  } catch(error){
    toast("No se pudieron activar las alertas sonoras.");
    console.error(error);
  }
}

function soundAlertButtonHtml(role){
  var label=role==="cocina"?"Activar sonido · pedidos nuevos":"Activar sonido · pedidos listos";
  return '<button type="button" class="sound-alert-control'+(soundAlertsEnabled?" enabled":"")+'" data-action="enable-sound-alerts" aria-pressed="'+soundAlertsEnabled+'">'
    +icon("bell",15)+(soundAlertsEnabled?"Sonido activado":label)+'</button>';
}

function renderRestaurantMap(){
  if(document.body.classList.contains("panel-only")) return;
  var mapElement=document.getElementById("restaurantMap");
  var emptyElement=document.getElementById("restaurantMapEmpty");
  var listElement=document.getElementById("restaurantMapList");
  if(!mapElement || !emptyElement || !listElement) return;

  var locations=Object.keys(RESTAURANTS).map(function(slug){
    var restaurant=RESTAURANTS[slug];
    if(restaurant.latitude===null || restaurant.latitude===undefined
      || restaurant.longitude===null || restaurant.longitude===undefined) return null;
    var latitude=Number(restaurant.latitude);
    var longitude=Number(restaurant.longitude);
    if(!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    return {restaurant:restaurant,latitude:latitude,longitude:longitude};
  }).filter(Boolean);
  listElement.innerHTML=locations.length?locations.map(function(location){
    return '<article class="map-location"><span class="map-pin">'+icon("mapPin")+'</span>'
      +'<div><b>'+esc(location.restaurant.name)+'</b><span>'+esc(location.restaurant.cuisine)+'</span></div>'
      +'<a href="https://www.openstreetmap.org/?mlat='+location.latitude+'&mlon='+location.longitude+'#map=15/'+location.latitude+'/'+location.longitude+'" target="_blank" rel="noopener noreferrer" aria-label="Ver '+esc(location.restaurant.name)+' en OpenStreetMap">Ver mapa</a></article>';
  }).join(""):'<p class="map-list-empty">Aún no hay ubicaciones confirmadas.</p>';
  mapElement.hidden=locations.length===0;
  emptyElement.hidden=locations.length>0;
  if(!locations.length){
    restaurantLeafletMarkers.forEach(function(marker){marker.remove();});
    restaurantLeafletMarkers=[];
    return;
  }
  if(!window.L){
    mapElement.innerHTML='<p class="map-load-error">No se pudo cargar el mapa. Revisa tu conexión e inténtalo de nuevo.</p>';
    return;
  }
  if(!restaurantLeafletMap){
    restaurantLeafletMap=window.L.map(mapElement,{scrollWheelZoom:false}).setView(
      [locations[0].latitude,locations[0].longitude],locations.length===1?13:5
    );
    window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",{
      maxZoom:19,
      attribution:'&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>'
    }).addTo(restaurantLeafletMap);
  }
  restaurantLeafletMarkers.forEach(function(marker){marker.remove();});
  restaurantLeafletMarkers=locations.map(function(location){
    return window.L.marker([location.latitude,location.longitude]).addTo(restaurantLeafletMap)
      .bindPopup('<b>'+esc(location.restaurant.name)+'</b><br>'+esc(location.restaurant.cuisine));
  });
  if(locations.length===1){
    restaurantLeafletMap.setView([locations[0].latitude,locations[0].longitude],13);
  }else{
    restaurantLeafletMap.fitBounds(locations.map(function(location){
      return [location.latitude,location.longitude];
    }),{padding:[24,24]});
  }
  window.setTimeout(function(){restaurantLeafletMap.invalidateSize();},50);
}

function applyRestaurantSnapshot(data){
  var updated=data.restaurants && data.restaurants[RESTAURANT.id];
  if(!updated) throw new Error("La respuesta del servidor no incluye este restaurante.");

  RESTAURANTS=data.restaurants;
  var restaurantSelect=document.getElementById("restaurantSelect");
  var restaurantOptions=Object.keys(RESTAURANTS).map(function(slug){
    return '<option value="'+esc(slug)+'">'+esc(RESTAURANTS[slug].name)+'</option>';
  }).join("");
  if(restaurantSelect && document.activeElement!==restaurantSelect && restaurantSelect.innerHTML!==restaurantOptions){
    restaurantSelect.innerHTML=restaurantOptions;
    restaurantSelect.value=RESTAURANT.id;
  }

  var soundEvent=detectOrderSoundEvents(updated);
  var snapshot=JSON.stringify(updated);
  if(snapshot===lastRestaurantSnapshot) return;
  if(hasActiveEditor()){
    if(soundEvent) announceOrderSound(soundEvent);
    return;
  }
  publicBaseUrl=data.publicBaseUrl||publicBaseUrl;
  RESTAURANT=updated;
  MENU=JSON.parse(JSON.stringify(updated.menu));
  BASE_MENU=JSON.parse(JSON.stringify(updated.menu));
  CATS=updated.categories;
  dishById={};
  MENU.forEach(function(dish){dishById[dish.id]=dish;});

  var unavailable={};
  MENU.forEach(function(dish){if(!dish.available) unavailable[dish.id]=true;});
  S.unavailable=unavailable;
  [S.cart,S.wCart].forEach(function(cart){
    Object.keys(cart).forEach(function(id){
      if(!dishById[id] || !dishById[id].available) delete cart[id];
    });
  });
  if(CATS.indexOf(S.cat)===-1) S.cat="Todo";
  if(CATS.indexOf(S.wCat)===-1) S.wCat="Todo";

  S.tables={};
  for(var i=1;i<=RESTAURANT.tableCount;i++) S.tables[i]={n:i,state:"libre",guests:0,since:null,sessionActive:false};
  updated.demo.tables.forEach(function(table){
    S.tables[table.id]={
      n:table.id,state:table.state,guests:table.guests,since:minsAgo(table.minutesAgo),
      sessionActive:!!table.sessionActive
    };
    if(!table.sessionActive) delete S.tablePins[table.id];
  });
  S.orders=updated.demo.orders.map(function(order){
    return {
      id:order.id,table:order.table,items:order.items,status:order.status,
      at:minsAgo(order.minutesAgo),note:order.note||"",paid:!!order.paid,source:order.source||"cliente"
    };
  });
  S.sales=updated.demo.sales;
  S.ordersToday=updated.demo.ordersToday;
  S.payments=updated.demo.payments.map(function(payment){
    return {table:payment.table,amount:payment.amount,method:payment.method,at:minsAgo(payment.minutesAgo)};
  });
  S.catSales=JSON.parse(JSON.stringify(updated.demo.categorySales));
  S.methodSales=JSON.parse(JSON.stringify(updated.demo.methodSales));
  S.staff=JSON.parse(JSON.stringify(updated.staff));
  renderRestaurantMap();
  if(S.role==="cliente" && S.sheet){
    refreshOpenCustomerSheet();
  }else{
    render();
  }
  lastRestaurantSnapshot=snapshot;
  if(soundEvent) announceOrderSound(soundEvent);
}

function announceOrderSound(event){
  if(event.role==="cocina"){
    playAlertSound("cocina");
    toast(event.count===1?"Nuevo pedido en cocina.":event.count+" pedidos nuevos en cocina.");
  } else {
    playAlertSound("camarero");
    toast(event.count===1?"Cocina tiene un pedido listo para entregar.":event.count+" pedidos listos para entregar.");
  }
}

function syncRestaurantData(){
  if(restaurantSyncing || localWritesInFlight>0 || document.hidden
    || Date.now()-lastLocalWriteAt<2000 || hasActiveEditor()) return;
  restaurantSyncing=true;
  fetch(restaurantDataUrl,{cache:"no-store"}).then(function(response){
    if(!response.ok) throw new Error("No se pudieron sincronizar los datos del restaurante (HTTP "+response.status+").");
    return response.json();
  }).then(applyRestaurantSnapshot).catch(function(error){
    console.error("Error al sincronizar la pantalla del restaurante:",error);
  }).finally(function(){
    restaurantSyncing=false;
  });
}

function startRestaurantSync(){
  if(restaurantSyncTimer!==null) return;
  restaurantSyncTimer=window.setInterval(syncRestaurantData,3000);
  document.addEventListener("visibilitychange",function(){
    if(!document.hidden) syncRestaurantData();
  });
}

function loadRestaurantData(){
  return fetch(restaurantDataUrl,{cache:"no-store"}).then(function(response){
    if(!response.ok) throw new Error("No se pudieron cargar los datos de restaurantes desde el servidor.");
    return response.json();
  }).then(function(data){
    RESTAURANTS=data.restaurants;
    publicBaseUrl=data.publicBaseUrl||"";
    var requestedId=new URLSearchParams(window.location.search).get("restaurantId");
    var id=(requestedId||data.defaultRestaurantId).toLowerCase();
    RESTAURANT=RESTAURANTS[id];
    if(!RESTAURANT && Object.keys(RESTAURANTS).length===1){
      id=Object.keys(RESTAURANTS)[0];
      RESTAURANT=RESTAURANTS[id];
    }
    if(!RESTAURANT) throw new Error("No existe el restaurante "+id);
    MENU=JSON.parse(JSON.stringify(RESTAURANT.menu));
    BASE_MENU=JSON.parse(JSON.stringify(RESTAURANT.menu));
    CATS=RESTAURANT.categories;
    dishById={};
    MENU.forEach(function(dish){dishById[dish.id]=dish;});

    var name=document.getElementById("restaurantName");
    if(name) name.textContent=RESTAURANT.name;
    var tenant=document.getElementById("tenantName");
    if(tenant) tenant.textContent="Restaurante "+RESTAURANT.name;
    var tenantMark=document.getElementById("tenantMark");
    if(tenantMark){
      tenantMark.textContent=RESTAURANT.name.slice(0,1);
      tenantMark.style.background=RESTAURANT.heroColor;
    }
    var tenantCuisine=document.getElementById("tenantCuisine");
    if(tenantCuisine) tenantCuisine.textContent="Especialidad: "+RESTAURANT.cuisine.toLowerCase();
    var demoTitle=document.getElementById("demoRestaurantTitle");
    if(demoTitle) demoTitle.textContent="Demo en vivo de Restaurante "+RESTAURANT.name;
    var demoCopy=document.getElementById("demoRestaurantCopy");
    if(demoCopy) demoCopy.textContent="Recorre cómo trabaja "+RESTAURANT.name+" con MenuMasterSoft: el cliente envía su pedido, cocina lo prepara y el equipo de sala completa el servicio.";
    var select=document.getElementById("restaurantSelect");
    if(select){
      select.innerHTML=Object.keys(RESTAURANTS).map(function(slug){
        return '<option value="'+esc(slug)+'">'+esc(RESTAURANTS[slug].name)+'</option>';
      }).join("");
      select.value=RESTAURANT.id;
      select.addEventListener("change",function(){
        var url=new URL(window.location.href);
        url.searchParams.set("restaurantId",select.value);
        window.location.href=url.toString();
      });
    }
    document.querySelectorAll("[data-restaurant-link]").forEach(function(link){
      link.href=link.getAttribute("data-restaurant-link")+"?restaurantId="+encodeURIComponent(RESTAURANT.id);
    });

    document.title=RESTAURANT.name+" · MenuMasterSoft";
    initState();
    var panel=new URLSearchParams(window.location.search).get("panel");
    if(["cocina","camarero","admin"].indexOf(panel)!==-1){
      S.role=panel;
      document.body.classList.add("panel-only");
    }
    dedicatedWaiterPanel=panel==="camarero";
    renderRestaurantMap();
    render();
    lastRestaurantSnapshot=JSON.stringify(RESTAURANT);
    startRestaurantSync();
    checkStaffAuth();
    return RESTAURANT;
  }).catch(function(error){
    var screen=document.getElementById("screen");
    if(screen) screen.innerHTML='<div class="empty"><b>No se pudo abrir este restaurante</b>'+esc(error.message)+'</div>';
    console.error(error);
    throw error;
  });
}

var ICONS = {
  qr:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M14 14h3v3h-3zM21 14v.01M14 21v.01M18 18h3v3h-3z"/>',
  flame:'<path d="M12 22c4.4 0 7-2.8 7-6.5 0-3-2-5.4-3.5-7C14 6.8 13 5 13 2c-3 2-5 4.6-5 7-1-.7-1.7-1.6-2-3-1.2 1.5-2 3.4-2 5.5C4 18.6 7.6 22 12 22z"/>',
  bell:'<path d="M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8"/><path d="M10.3 21a2 2 0 0 0 3.4 0"/>',
  grid:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  mapPin:'<path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0z"/><circle cx="12" cy="10" r="2.5"/>',
  check:'<path d="M20 6 9 17l-5-5"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  receipt:'<path d="M5 3h14v18l-2.3-1.6L14.4 21l-2.4-1.6L9.6 21l-2.3-1.6L5 21z"/><path d="M9 8h6M9 12h6"/>',
  send:'<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
  chef:'<path d="M6 13.9A4 4 0 0 1 7.4 6a5.5 5.5 0 0 1 9.2 0A4 4 0 0 1 18 13.9V18H6z"/><path d="M6 21h12"/>',
  circle:'<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.5"/>',
  bread:'<path d="M4 10a8 6 0 0 1 16 0c0 2-1 3-2 4v5H6v-5c-1-1-2-2-2-4z"/><path d="M9 9l1.5 2M13.5 9 15 11"/>',
  leaf:'<path d="M5 19C5 10 12 4 20 4c0 8-5 15-14 15"/><path d="M5 19c3-6 7-10 11-12"/>',
  pan:'<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="3"/><path d="M2.5 12H4M20 12h1.5"/>',
  egg:'<path d="M12 3c3.2 0 6.5 6.2 6.5 11a6.5 6.5 0 1 1-13 0C5.5 9.2 8.8 3 12 3z"/><circle cx="12" cy="14.5" r="2.6"/>',
  fish:'<path d="M3 12c2.8-3.8 6.4-5.7 10-5.7 3 0 5.7 1.4 8 3.2-1 .8-1.5 1.6-1.5 2.5s.5 1.7 1.5 2.5c-2.3 1.8-5 3.2-8 3.2-3.6 0-7.2-1.9-10-5.7z"/><circle cx="7.5" cy="11" r=".6" fill="currentColor"/>',
  glass:'<path d="M6 3h12l-1.2 7a4.9 4.9 0 0 1-9.6 0z"/><path d="M12 15v6M8.5 21h7"/>',
  coffee:'<path d="M4 9h13v6a5 5 0 0 1-5 5h-3a5 5 0 0 1-5-5z"/><path d="M17 10h1.5a2.5 2.5 0 0 1 0 5H17"/><path d="M8 3.5c0 1-1 1.2-1 2.2M12 3.5c0 1-1 1.2-1 2.2"/>',
  cake:'<path d="M4 21h16M5 21v-6a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v6"/><path d="M5 17c1.7 1.4 3.3-1.4 5 0s3.3-1.4 5 0 2.6-1 4-.4"/><path d="M12 9V6M12 3.5v.01"/>',
  note:'<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  card:'<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M2.5 10h19"/>',
  users:'<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.4 3.4-5 6.5-5s5.7 1.6 6.5 5"/><path d="M16 5a3.5 3.5 0 0 1 0 6.6M18.5 15.4c1.6.7 2.6 2.2 3 4.6"/>',
  tray:'<path d="M3 17h18"/><path d="M5 17a7 7 0 0 1 14 0"/><path d="M12 10V8M10 8h4"/><path d="M4 21h16"/>',
  phone:'<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
  wallet:'<path d="M3 7a2 2 0 0 1 2-2h13a1 1 0 0 1 1 1v2"/><path d="M3 7v11a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1H5a2 2 0 0 1-2-2z"/><circle cx="16.5" cy="15" r="1" fill="currentColor"/>',
  chart:'<path d="M4 20V10M10 20V4M16 20v-8M22 20H2"/>',
  menu:'<path d="M4 6h16M4 12h16M4 18h10"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  lock:'<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  db:'<ellipse cx="12" cy="5.5" rx="7.5" ry="2.8"/><path d="M4.5 5.5v13c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8v-13"/><path d="M4.5 12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8"/>',
  bolt:'<path d="M13 2 4.5 13.5H11L9.5 22 19 10h-6.5z"/>',
  expand:'<path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M3 16v3a2 2 0 0 0 2 2h3"/>',
  compress:'<path d="M8 3v3a2 2 0 0 1-2 2H3M16 3v3a2 2 0 0 0 2 2h3M21 16h-3a2 2 0 0 0-2 2v3M3 16h3a2 2 0 0 1 2 2v3"/>'
};
function icon(name, size){
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"'+(size?' width="'+size+'" height="'+size+'"':'')+'>'+(ICONS[name]||"")+'</svg>';
}

var screenFullscreenFallback=false;
function isScreenFullscreen(){
  var screen=document.getElementById("screen");
  return screenFullscreenFallback || (!!screen && document.fullscreenElement===screen);
}
function screenFullscreenButtonHtml(){
  var active=isScreenFullscreen();
  var label=active?"Salir de pantalla completa":"Ampliar a pantalla completa";
  var logout=staffAuthenticated&&document.body.classList.contains("panel-only")
    ?'<button type="button" class="screen-logout-button" data-action="staff-logout">Cerrar sesión</button>'
    :"";
  return logout+'<button type="button" class="screen-fullscreen-button" data-action="toggle-screen-fullscreen" aria-label="'+label+'" aria-pressed="'+active+'" title="'+label+'">'+icon(active?"compress":"expand",20)+'</button>';
}
function updateScreenFullscreenButton(){
  var button=document.querySelector(".screen-fullscreen-button");
  if(!button)return;
  var active=isScreenFullscreen();
  var label=active?"Salir de pantalla completa":"Ampliar a pantalla completa";
  button.setAttribute("aria-label",label);
  button.setAttribute("aria-pressed",String(active));
  button.title=label;
  button.innerHTML=icon(active?"compress":"expand",20);
}
function leaveScreenFullscreenFallback(){
  screenFullscreenFallback=false;
  document.body.classList.remove("screen-fullscreen-fallback");
  render();
}
function enterScreenFullscreenFallback(error){
  screenFullscreenFallback=true;
  document.body.classList.add("screen-fullscreen-fallback");
  render();
  toast("El navegador no permite pantalla completa nativa; se amplió el panel.");
  if(error) console.error("No se pudo activar pantalla completa nativa.",error);
}
function toggleScreenFullscreen(){
  if(screenFullscreenFallback){
    leaveScreenFullscreenFallback();
    return;
  }
  var screen=document.getElementById("screen");
  if(document.fullscreenElement===screen){
    document.exitFullscreen().catch(function(error){
      toast("No se pudo salir de pantalla completa.");
      console.error(error);
    });
    return;
  }
  if(!screen || typeof screen.requestFullscreen!=="function"){
    enterScreenFullscreenFallback();
    return;
  }
  try{
    screen.requestFullscreen().catch(enterScreenFullscreenFallback);
  }catch(error){
    enterScreenFullscreenFallback(error);
  }
}

/* ============ estado ============ */
var S, orderSeq;
function minsAgo(m){ return Date.now() - m*60000; }
function mkOrder(table, items, status, agoMin, note, paid, source){
  orderSeq += 1;
  return { id:"P-"+(1040+orderSeq), table:table, items:items, status:status, at:minsAgo(agoMin),
           note:note||"", paid:!!paid, source:source||"cliente" };
}
function initState(){
  orderSeq = 0;
  var demo=RESTAURANT.demo;
  var unavailable={};
  MENU.forEach(function(dish){if(!dish.available) unavailable[dish.id]=true;});
  S = {
    role:"cliente", cat:"Todo", cart:{}, note:"", sheet:null,
    payChoice:"ahora", payMethod:"tarjeta",
    unavailable:unavailable, selectedTable:RESTAURANT.defaultTableId, adminTab:"salon",
    tablePins:{}, tablePinInput:"", tablePinError:"",
    wOpen:false, wTable:RESTAURANT.defaultTableId, wCat:"Todo", wCart:{}, wNote:"",
    menuImport:{checking:false,loading:false,status:null,preview:null,result:null,error:""},
    sales:demo.sales, ordersToday:demo.ordersToday, tablesFreed:demo.tablesFreed,
    payments:demo.payments.map(function(payment){
      return {table:payment.table,amount:payment.amount,method:payment.method,at:minsAgo(payment.minutesAgo)};
    }), catSales:JSON.parse(JSON.stringify(demo.categorySales)),
    methodSales:JSON.parse(JSON.stringify(demo.methodSales)),
    flags:{ordered:false, cooked:false, delivered:false, bill:false, freed:false},
    tables:{}, orders:[], log:[], staff:JSON.parse(JSON.stringify(RESTAURANT.staff))
  };
  for(var i=1;i<=RESTAURANT.tableCount;i++) S.tables[i]={n:i,state:"libre",guests:0,since:null,sessionActive:false};
  demo.tables.forEach(function(table){
    S.tables[table.id]={
      n:table.id,state:table.state,guests:table.guests,since:minsAgo(table.minutesAgo),
      sessionActive:!!table.sessionActive
    };
  });
  demo.orders.forEach(function(order){
    var demoOrder=mkOrder(order.table,order.items,order.status,order.minutesAgo,order.note,order.paid,order.source);
    demoOrder.id=order.id;
    S.orders.push(demoOrder);
  });
  S.payments=demo.payments.map(function(payment){
    return {table:payment.table,amount:payment.amount,method:payment.method,at:minsAgo(payment.minutesAgo)};
  });
  S.log=demo.activity.map(function(activity){
    return {html:activity.html,tone:activity.tone,at:minsAgo(activity.minutesAgo)};
  });
}
function addLog(html, tone, at){
  S.log.unshift({html:html, tone:tone||"", at:at||Date.now()});
  if(S.log.length>30) S.log.pop();
}

/* ============ utilidades ============ */
function eur(v){ return v.toLocaleString("es-ES",{style:"currency",currency:RESTAURANT?RESTAURANT.currency:"EUR"}); }
function clock(ts){ var d=new Date(ts); return ("0"+d.getHours()).slice(-2)+":"+("0"+d.getMinutes()).slice(-2); }
function elapsed(ts){
  var m=Math.max(0,Math.floor((Date.now()-ts)/60000));
  if(m<1) return "ahora";
  if(m<60) return m+" min";
  return Math.floor(m/60)+" h "+(m%60)+" min";
}
function esc(s){ return String(s).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];}); }
function orderItemPrice(item){
  if(typeof item.price==="number") return item.price;
  var dish=dishById[item.id];
  if(dish) return dish.price;
  throw new Error("No se encontró el precio del artículo "+item.id+".");
}
function orderItemName(item){
  var dish=dishById[item.id];
  return item.name||(dish&&dish.name)||("Plato no disponible ("+item.id+")");
}
function orderTotal(o){ return o.items.reduce(function(s,it){return s+orderItemPrice(it)*it.qty;},0); }
function tableOrders(n){ return S.orders.filter(function(o){return o.table===n;}); }
function tableTotal(n){ return tableOrders(n).reduce(function(s,o){return s+orderTotal(o);},0); }
function tableDue(n){ return tableOrders(n).filter(function(o){return !o.paid;}).reduce(function(s,o){return s+orderTotal(o);},0); }
function cartCount(c){ return Object.keys(c).reduce(function(s,k){return s+c[k];},0); }
function cartTotal(c){ return Object.keys(c).reduce(function(s,k){return s+dishById[k].price*c[k];},0); }
function activeOrders(){ return S.orders.filter(function(o){return o.status!=="entregado";}); }
function statusLabel(st){ return {nuevo:"Recibido",preparando:"Preparando",listo:"Listo",entregado:"Entregado"}[st]; }
function primaryWaiter(){ return S.staff.filter(function(p){return p.id===RESTAURANT.primaryWaiterId;})[0]; }
function recordPayment(table, amount, method, orders){
  if(amount<=0) return;
  S.sales += amount;
  S.payments.unshift({table:table, amount:amount, method:method, at:Date.now()});
  S.methodSales[method] = (S.methodSales[method]||0) + amount;
  (orders||[]).forEach(function(o){
    o.items.forEach(function(it){
      var d=dishById[it.id];
      S.catSales[d.cat] = (S.catSales[d.cat]||0) + orderItemPrice(it)*it.qty;
    });
  });
}
var toastTimer=null;
function toast(msg){
  var t=document.getElementById("toast");
  t.innerHTML=icon("check")+ "<span>"+msg+"</span>";
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer=setTimeout(function(){t.classList.remove("show");},3600);
}
function tableQrUrl(tableNumber){
  var base=(publicBaseUrl||window.location.origin).replace(/\/+$/,"")+"/";
  var url=new URL("MenuMasterSoft/cliente.html",base);
  url.searchParams.set("restaurantId",RESTAURANT.id);
  url.searchParams.set("tableNumber",tableNumber);
  return url.toString();
}
function qrSvg(n,url){
  var code=qrcode(0,"M");
  code.addData(url,"Byte");
  code.make();
  return code.createSvgTag({cellSize:4,margin:4,scalable:true})
    .replace("<svg ","<svg class=\"qr-image\" role=\"img\" aria-label=\"Código QR de la mesa "+n+"\" ");
}
function tableSessionStorageKey(tableNumber){
  return "menumaster:"+RESTAURANT.id+":table:"+tableNumber;
}
function getTableSessionToken(tableNumber){
  return sessionStorage.getItem(tableSessionStorageKey(tableNumber))||"";
}
function clearTableSessionToken(tableNumber,message){
  sessionStorage.removeItem(tableSessionStorageKey(tableNumber));
  S.tablePinError=message||"La sesión de esta mesa terminó. Pide un PIN nuevo al camarero.";
  render();
}
function staffLoginHtml(){
  var title=dedicatedWaiterPanel?"Acceso de camarero":"Acceso de personal";
  var description=dedicatedWaiterPanel
    ?"Introduce tu código individual de seis cifras para abrir la pantalla de camarero."
    :staffAccessType==="waiter"
      ?"El código de camarero solo permite abrir su pantalla. Usa la clave compartida del personal para acceder aquí."
      :"Introduce la clave compartida del personal para abrir esta pantalla.";
  var label=dedicatedWaiterPanel?"Código individual":"Clave del personal";
  var placeholder=dedicatedWaiterPanel?"Código personal de seis cifras":(staffLoginVisibleKey||"Clave de acceso del personal");
  return '<section class="staff-login"><h3>'+title+'</h3>'
    +'<p>'+description+'</p>'
    +'<form id="staffLoginForm"><label for="staffAccessKey">'+label+'</label>'
    +'<input class="inp" id="staffAccessKey" name="'+(dedicatedWaiterPanel?"code":"key")+'" type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" value="'+(dedicatedWaiterPanel?"":esc(staffLoginVisibleKey))+'" placeholder="'+esc(placeholder)+'" required>'
    +'<button class="btn btn-palm" type="submit">Iniciar sesión</button>'
    +(staffLoginError?'<p class="staff-login-error" role="alert">'+esc(staffLoginError)+'</p>':"")
    +'</form></section>';
}
function checkStaffAuth(){
  fetch(staffAuthApiUrl,{cache:"no-store"}).then(function(response){
    if(!response.ok) throw new Error("No se pudo comprobar la sesión del personal.");
    return response.json();
  }).then(function(data){
    staffAccessType=data.accessType||"none";
    if(data.authenticated && staffAccessType==="waiter"){
      if(dedicatedWaiterPanel && data.restaurantId===RESTAURANT.id){
        S.role="camarero";
        document.body.classList.add("panel-only");
        staffAuthenticated=true;
      }else{
        staffAuthenticated=false;
      }
    }else{
      staffAuthenticated=!!data.authenticated && (!dedicatedWaiterPanel || staffAccessType==="waiter");
    }
    staffCsrfToken=data.csrfToken||"";
    staffLoginVisibleKey=data.staffKeyVisible||"";
    if(staffAuthenticated || S.role==="cliente" || staffLoginVisibleKey || dedicatedWaiterPanel || staffAccessType==="waiter") render();
    if(staffAuthenticated) syncRestaurantData();
  }).catch(function(error){
    console.error("Error al comprobar el acceso del personal:",error);
  });
}
function verifyTablePin(tableNumber,pin){
  fetch(tableSessionApiUrl,{
    method:"POST",
    headers:{"Content-Type":"application/json"},
    body:JSON.stringify({action:"verify",restaurantId:RESTAURANT.id,tableNumber:tableNumber,pin:pin})
  }).then(function(response){
    return response.json().then(function(data){
      if(!response.ok) throw new Error(data.error||"No se pudo validar el PIN.");
      return data;
    });
  }).then(function(data){
    sessionStorage.setItem(tableSessionStorageKey(tableNumber),data.accessToken);
    S.tablePinInput="";
    S.tablePinError="";
    render();
    toast("Mesa verificada. Ya puedes enviar pedidos.");
  }).catch(function(error){
    S.tablePinError=error.message;
    render();
    toast(error.message);
  });
}
function openTableSession(tableNumber){
  localWritesInFlight+=1;
  lastLocalWriteAt=Date.now();
  fetch(tableSessionApiUrl,{
    method:"POST",
    headers:{"Content-Type":"application/json","X-CSRF-Token":staffCsrfToken},
    body:JSON.stringify({action:"open",restaurantId:RESTAURANT.id,tableNumber:tableNumber})
  }).then(function(response){
    return response.json().then(function(data){
      if(!response.ok) throw new Error(data.error||"No se pudo abrir la sesión de la mesa.");
      return data;
    });
  }).then(function(data){
    S.tablePins[tableNumber]=data.pin;
    S.tables[tableNumber].sessionActive=true;
    render();
    toast("PIN temporal para la mesa "+tableNumber+": "+data.pin+". Entrégalo solo a sus clientes.");
  }).catch(function(error){
    toast(error.message);
    console.error(error);
  }).finally(function(){
    localWritesInFlight-=1;
    lastLocalWriteAt=Date.now();
  });
}

/* ============ cabecera: roles, pasos, tecnología, registro ============ */
var ROLES=[
  {id:"cliente",  name:"Cliente",       desc:"Carta QR · pedidos desde la mesa",        icon:"qr",   color:"#e8502f", device:"phone"},
  {id:"cocina",   name:"Cocina",        desc:"Pedidos nuevos · seguimiento en directo", icon:"chef", color:"#0b1226", device:"wide"},
  {id:"camarero", name:"Camarero",      desc:"Entrega pedidos · atiende las mesas",    icon:"bell", color:"#0e86a8", device:"phone"},
  {id:"admin",    name:"Administrador", desc:"Mesas, carta, ventas y equipo",           icon:"grid", color:"#c2255c", device:"wide"}
];
function roleBadge(id){
  if(id==="cocina") return S.orders.filter(function(o){return o.status==="nuevo";}).length;
  if(id==="camarero") return S.orders.filter(function(o){return o.status==="listo";}).length +
    Object.keys(S.tables).filter(function(k){return S.tables[k].state==="cuenta";}).length;
  if(id==="admin") return Object.keys(S.tables).filter(function(k){return S.tables[k].state==="cuenta";}).length;
  return 0;
}
function renderRoles(){
  document.getElementById("roles").innerHTML = ROLES.map(function(r){
    var b=roleBadge(r.id);
    return '<button type="button" id="tab-'+r.id+'" class="role'+(S.role===r.id?" active":"")+'" role="tab" aria-controls="screen"'
      +' aria-selected="'+(S.role===r.id)+'" tabindex="'+(S.role===r.id?"0":"-1")+'" aria-label="'+r.name+' · '+r.desc+'" title="'+r.desc+'"'
      +' data-action="role" data-role="'+r.id+'">'
      + (b? '<span class="badge" aria-hidden="true">'+b+'</span>' : "")
      + '<span class="ric" style="background:'+r.color+'">'+icon(r.icon)+'</span><b>'+r.name+'</b></button>';
  }).join("");
}
var STEPS=[
  {who:"Cliente",      txt:"Consulta la carta y envía su pedido desde la mesa {table}", flag:"ordered"},
  {who:"Cocina",       txt:"Recibe el pedido y actualiza su preparación",              flag:"cooked"},
  {who:"Camarero",     txt:"Recibe el aviso y entrega el pedido en la mesa {table}",   flag:"delivered"},
  {who:"Cliente",      txt:"Solicita la cuenta desde su móvil",                        flag:"bill"},
  {who:"Tu equipo",    txt:"Gestiona el cobro y deja la mesa lista para el siguiente servicio", flag:"freed"}
];
function renderSteps(){
  var firstPending=true;
  document.getElementById("steps").innerHTML = STEPS.map(function(st,i){
    var done=S.flags[st.flag], cls="";
    if(done) cls="done";
    else if(firstPending){ cls="now"; firstPending=false; }
    return '<li class="'+cls+'"><span class="n">'+(done?icon("check",13):(i+1))+'</span>'
      +'<span class="txt"><span class="who">'+st.who+'</span>'+st.txt.replace("{table}",RESTAURANT.defaultTableId)+'</span></li>';
  }).join("");
}
function renderTech(){
  var items=[
    {icon:"bolt", color:"#4f46e5", html:"<b>Carta QR por mesa:</b> tus clientes consultan el menú desde el móvil, sin descargar una aplicación."},
    {icon:"db",   color:"#0b1226", html:"<b>Pedidos conectados:</b> cocina recibe el pedido con su mesa y las indicaciones del cliente."},
    {icon:"card", color:"#0891b2", html:"<b>Servicio coordinado:</b> sala recibe avisos cuando los platos están listos y puede organizar las entregas."},
    {icon:"qr",   color:"#ff5a36", html:"<b>Control del local:</b> gestiona mesas, carta, precios y permisos desde el panel de administración."}
  ];
  document.getElementById("techList").innerHTML = items.map(function(it){
    return '<li><span class="tic" style="background:'+it.color+'">'+icon(it.icon)+'</span><span>'+it.html+'</span></li>';
  }).join("");
}
function renderLog(){
  document.getElementById("log").innerHTML = S.log.map(function(l){
    return '<li><time>'+clock(l.at)+'</time><span class="ldot '+l.tone+'"></span><span>'+l.html+'</span></li>';
  }).join("");
}

/* ============ pantalla cliente ============ */
function dishHtml(d, cart, prefix){
  var off=!!S.unavailable[d.id], q=cart[d.id]||0;
  var control;
  if(off) control='<span class="pill red">Agotado</span>';
  else if(q===0) control='<button type="button" class="add-btn" data-action="'+prefix+'add" data-id="'+d.id+'" aria-label="Añadir '+esc(d.name)+'">+</button>';
  else control='<div class="stepper"><button type="button" data-action="'+prefix+'sub" data-id="'+d.id+'" aria-label="Quitar uno de '+esc(d.name)+'">−</button>'
    +'<span class="q">'+q+'</span><button type="button" class="add" data-action="'+prefix+'add" data-id="'+d.id+'" aria-label="Añadir otro de '+esc(d.name)+'">+</button></div>';
  return '<article class="dish'+(off?" off":"")+'">'
    +'<span class="thumb" style="background:'+d.color+'">'+icon(d.icon)+(d.imageUrl?'<img class="thumb-image" src="'+esc(d.imageUrl)+'" alt="" aria-hidden="true">':"")+'</span>'
    +'<div class="info"><h4>'+esc(d.name)+(d.tag?'<span class="tag">'+esc(d.tag)+'</span>':"")+'</h4>'
    +'<p>'+esc(d.desc)+'</p><span class="price">'+eur(d.price)+'</span></div>'+control+'</article>';
}
function catsHtml(current, action){
  return '<div class="cats" role="tablist" aria-label="Categorías de la carta">'
    + CATS.map(function(c){return '<button type="button" class="cat'+(current===c?" active":"")+'" data-action="'+action+'" data-cat="'+c+'">'+c+'</button>';}).join("")
    +'</div>';
}
function myOrder(){
  var mine=tableOrders(RESTAURANT.defaultTableId);
  return mine.length? mine[mine.length-1] : null;
}
function trackerHtml(){
  var o=myOrder(); if(!o) return "";
  var stages=["nuevo","preparando","listo","entregado"];
  var labels=["Recibido","Preparando","Listo","En tu mesa"];
  var idx=stages.indexOf(o.status);
  var steps=stages.map(function(st,i){
    var cls = i<idx? "on" : (i===idx? (st==="entregado"?"on":"on current") : "");
    var inner = (i<idx || (st==="entregado"&&i===idx)) ? icon("check") : icon(i===0?"receipt":i===1?"flame":i===2?"bell":"tray");
    return '<div class="tstep '+cls+'"><span class="td">'+inner+'</span>'+labels[i]+'</div>';
  }).join("");
  var msg = {
    nuevo:"Cocina ya tiene tu pedido",
    preparando:"Tu pedido se está preparando",
    listo:"¡Listo! El camarero lo trae ahora",
    entregado:"Pedido entregado. ¡Buen provecho!"
  }[o.status];
  return '<section class="tracker" aria-label="Estado de tu pedido"><h4><span class="tracker-title">'+msg+'</span>'
    +'<span class="tracker-meta">'+(o.paid?'<span class="pill green">Pagado</span>':'<span class="pill amber">Por pagar</span>')
    +'<span class="mono tracker-id">'+o.id+'</span></span></h4>'
    +'<div class="tsteps">'+steps+'</div></section>';
}
function viewCliente(){
  var tableId=RESTAURANT.defaultTableId;
  var table=S.tables[tableId], total=tableTotal(tableId), due=tableDue(tableId);
  var hasTableAccess=!!getTableSessionToken(tableId);
  var dishes=MENU.filter(function(d){return S.cat==="Todo"||d.cat===S.cat;});
  var heroImage=RESTAURANT.heroImage?new URL(RESTAURANT.heroImage,restaurantAssetsUrl).href:"";
  var billHtml="";
  if(total>0 && due>0 && table.state!=="cuenta"){
    billHtml+='<div class="billbox"><div><small>Por pagar en tu mesa</small><b>'+eur(due)+'</b></div>'
      +'<button type="button" class="btn btn-coral" data-action="open-bill">'+icon("receipt")+'Pedir la cuenta</button></div>';
  } else if(total>0 && due>0 && table.state==="cuenta"){
    billHtml+='<div class="billbox"><div><small>Cuenta pedida · el camarero viene con el datáfono</small><b>'+eur(due)+'</b></div>'
      +'<button type="button" class="btn btn-sea" data-action="open-bill">'+icon("phone")+'Mejor pago desde el móvil</button></div>';
  } else if(total>0 && due===0){
    billHtml+='<div class="billbox paid"><div><small>Todo pagado · gracias por venir a '+esc(RESTAURANT.name)+'</small><b>'+eur(total)+'</b></div>'
      +'<small>La mesa se libera desde la pantalla del camarero o administrador.</small></div>';
  }
  var html=''
  +'<div class="hero" style="background:'+RESTAURANT.heroColor+'"><img src="'+esc(heroImage)+'" alt="'+esc(RESTAURANT.name+" restaurant hero")+'"'+(heroImage?"":" hidden")+'>'
  +'<div class="hero-txt"><div><h3>'+esc(RESTAURANT.name)+'</h3><p>'+esc(RESTAURANT.cuisine)+' · '+esc(RESTAURANT.openingHours)+'</p></div>'
  +'<div class="mesa-pill"><small>Tu mesa</small><b>'+tableId+'</b></div></div><div class="band" aria-hidden="true"></div></div>'
  +'<div class="qr-note">'+icon("qr")+'<span>Has entrado con el QR de tu mesa '+tableId+'. Pide sin esperar y paga al pedir o al final, como prefieras.</span></div>'
  + trackerHtml()
  + (hasTableAccess?"":'<form class="table-pin-gate" id="tablePinForm"><b>Confirma que estás en la mesa</b><p>El QR abre la carta; pide al camarero el PIN temporal de seis cifras para poder enviar pedidos.</p>'
    +'<div class="table-pin-row"><input class="inp" id="tablePinInput" type="password" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" placeholder="······" value="'+esc(S.tablePinInput)+'" required>'
    +'<button type="submit" class="btn btn-palm">Validar PIN</button></div>'
    +(S.tablePinError?'<p class="client-access-error" role="alert">'+esc(S.tablePinError)+'</p>':"")+'</form>')
  + billHtml
  + catsHtml(S.cat,"cat")
  +'<div class="menu">'+dishes.map(function(d){return dishHtml(d,S.cart,"");}).join("")+'</div>';
  if(cartCount(S.cart)>0){
    html+='<div class="cartbar"><button type="button" class="btn btn-coral" data-action="open-cart">'
      +'<span>Ver mi pedido · '+cartCount(S.cart)+(cartCount(S.cart)===1?" plato":" platos")+'</span><span class="mono">'+eur(cartTotal(S.cart))+'</span></button></div>';
  } else {
    html+='<div style="height:22px"></div>';
  }
  if(S.sheet==="cart") html+=cartSheet();
  if(S.sheet==="bill") html+=billSheet();
  return html;
}
function methodsHtml(){
  var methods=[{id:"tarjeta",label:"Tarjeta",icon:"card"},{id:"bizum",label:"Bizum",icon:"phone"}];
  return '<div class="methods" role="radiogroup" aria-label="Método de pago">'
    + methods.map(function(m){
        return '<button type="button" class="method'+(S.payMethod===m.id?" sel":"")+'" data-action="pay-method" data-m="'+m.id+'" role="radio" aria-checked="'+(S.payMethod===m.id)+'">'+icon(m.icon)+m.label+'</button>';
      }).join("")+'</div>';
}
function cartSheet(){
  var tableId=RESTAURANT.defaultTableId;
  var lines=Object.keys(S.cart).map(function(id){
    var d=dishById[id];
    return '<div class="cline"><span><span class="cq">'+S.cart[id]+'×</span> '+esc(d.name)+'</span><span class="cp">'+eur(d.price*S.cart[id])+'</span></div>';
  }).join("");
  var now=S.payChoice==="ahora";
  return '<div class="drawer" data-action="close-sheet-bg"><div class="sheet" role="dialog" aria-label="Tu pedido">'
    +'<h3>Tu pedido</h3><p class="sub2">Se enviará directamente a cocina para la mesa '+tableId+'.</p>'
    + lines
    +'<input class="inp note-in" id="noteInput" type="text" maxlength="90" placeholder="Nota para cocina: sin picante, la arepa bien dorada…" value="'+esc(S.note)+'">'
    +'<div class="total-row"><span>Total</span><span>'+eur(cartTotal(S.cart))+'</span></div>'
    +'<p class="pay-q">¿Cuándo quieres pagar?</p>'
    +'<div class="pay-opts">'
    +'<button type="button" class="pay-opt'+(now?" sel":"")+'" data-action="pay-choice" data-c="ahora" aria-pressed="'+now+'">'
    +'<span class="pic" style="background:var(--palm)">'+icon("wallet")+'</span><b>Pagar ahora</b>'
    +'<span>Desde tu móvil, al enviar el pedido. Al terminar, te levantas y ya.</span></button>'
    +'<button type="button" class="pay-opt'+(!now?" sel":"")+'" data-action="pay-choice" data-c="final" aria-pressed="'+(!now)+'">'
    +'<span class="pic" style="background:var(--sea)">'+icon("receipt")+'</span><b>Pagar al final</b>'
    +'<span>Como siempre: pides la cuenta cuando termines y pagas entonces.</span></button>'
    +'</div>'
    +(now? methodsHtml() : "")
    +'<button type="button" class="btn '+(now?"btn-palm":"btn-coral")+'" style="width:100%;margin-top:16px;padding:16px" data-action="send">'
    +(now? icon("card")+"Pagar "+eur(cartTotal(S.cart))+" y enviar a cocina" : icon("send")+"Enviar a cocina · pago al final")
    +'</button>'
    +'<button type="button" class="btn btn-line" style="width:100%;margin-top:10px" data-action="close-sheet">Seguir mirando la carta</button>'
    +(now? '<p class="demo-note">Pago de demostración: no se cobra nada real.</p>' : "")
    +'</div></div>';
}
function billSheet(){
  var tableId=RESTAURANT.defaultTableId;
  var due=tableDue(tableId);
  var lines=tableOrders(tableId).filter(function(o){return !o.paid;}).map(function(o){
    return o.items.map(function(it){
      return '<div class="cline"><span><span class="cq">'+it.qty+'×</span> '+esc(orderItemName(it))+'</span><span class="cp">'+eur(orderItemPrice(it)*it.qty)+'</span></div>';
    }).join("");
  }).join("");
  return '<div class="drawer" data-action="close-sheet-bg"><div class="sheet" role="dialog" aria-label="Tu cuenta">'
    +'<h3>La cuenta · mesa '+tableId+'</h3><p class="sub2">Págala ahora desde tu móvil o pide que venga el camarero con el datáfono.</p>'
    + lines
    +'<div class="total-row"><span>Total a pagar</span><span>'+eur(due)+'</span></div>'
    + methodsHtml()
    +'<button type="button" class="btn btn-palm" style="width:100%;margin-top:16px;padding:16px" data-action="pay-bill">'+icon("card")+'Pagar '+eur(due)+' desde el móvil</button>'
    +'<button type="button" class="btn btn-line" style="width:100%;margin-top:10px" data-action="bill-waiter">'+icon("bell")+'Que venga el camarero con el datáfono</button>'
    +'<button type="button" class="btn btn-line" style="width:100%;margin-top:10px" data-action="close-sheet">Todavía no, seguimos un rato</button>'
    +'<p class="demo-note">Pago de demostración: no se cobra nada real.</p>'
    +'</div></div>';
}
function refreshOpenCustomerSheet(){
  var currentSheet=document.querySelector("#screen .drawer .sheet");
  if(!currentSheet || hasActiveEditor()) return;
  var staging=document.createElement("div");
  staging.innerHTML=S.sheet==="cart"?cartSheet():billSheet();
  var updatedSheet=staging.querySelector(".sheet");
  if(updatedSheet && currentSheet.innerHTML!==updatedSheet.innerHTML){
    currentSheet.innerHTML=updatedSheet.innerHTML;
  }
}

/* ============ pantalla cocina ============ */
function ticketHtml(o){
  var late = o.status!=="listo" && (Date.now()-o.at)>12*60000;
  var btn = o.status==="nuevo"
    ? '<button type="button" class="btn btn-coral" data-action="kitchen-next" data-id="'+o.id+'">'+icon("flame")+'Empezar a preparar</button>'
    : o.status==="preparando"
    ? '<button type="button" class="btn btn-palm" data-action="kitchen-next" data-id="'+o.id+'">'+icon("bell")+'Marcar listo · avisar camarero</button>'
    : '<button type="button" class="btn btn-line" disabled>'+icon("clock")+'Esperando al camarero…</button>';
  return '<article class="ticket '+(o.status==="preparando"?"prep":o.status==="listo"?"ready":"")+'">'
    +'<div class="thead"><div><div class="mesa">Mesa '+o.table+'</div><span class="oid">'+o.id+' · '+clock(o.at)+' · '+(o.source==="camarero"?"lo tomó el camarero":"desde el QR")+'</span></div>'
    +'<span class="wait'+(late?" late":"")+'" data-wait="'+o.at+'">'+icon("clock")+'<span>'+elapsed(o.at)+'</span></span></div>'
    +'<ul>'+o.items.map(function(it){return '<li><span class="tq">'+it.qty+'×</span><span>'+esc(orderItemName(it))+'</span></li>';}).join("")+'</ul>'
    +(o.note? '<div class="tnote">'+icon("note")+'<span>'+esc(o.note)+'</span></div>' : "")
    + btn +'</article>';
}
function viewCocina(){
  var cols=[
    {st:"nuevo",      label:"Entran",     color:"var(--mango)", empty:"Sin pedidos nuevos. En cuanto una mesa pida desde el QR o el camarero tome un pedido, aparecerá aquí."},
    {st:"preparando", label:"Preparando", color:"#ff7a59",      empty:"Nada en los fogones ahora mismo."},
    {st:"listo",      label:"Salen",      color:"#3ecf8e",      empty:"Nada esperando en el pase."}
  ];
  var act=activeOrders();
  var avg = act.length? Math.round(act.reduce(function(s,o){return s+(Date.now()-o.at)/60000;},0)/act.length) : 0;
  var html='<div class="khead"><div><h3>Cocina · pase en directo</h3><p>Los pedidos entran solos desde las mesas y desde la app del camarero. Marca cada plato al salir.</p></div>'
    +soundAlertButtonHtml("cocina")
    +'<div class="kstats">'
    +'<div class="kstat"><b>'+act.length+'</b><small>En curso</small></div>'
    +'<div class="kstat"><b>'+avg+' min</b><small>Espera media</small></div>'
    +'<div class="kstat"><b>'+S.orders.filter(function(o){return o.status==="entregado";}).length+'</b><small>Servidos</small></div>'
    +'</div></div><div class="kcols">';
  html+=cols.map(function(c){
    var list=S.orders.filter(function(o){return o.status===c.st;}).sort(function(a,b){return a.at-b.at;});
    return '<section class="kcol"><h4><i style="background:'+c.color+'"></i>'+c.label+'<span class="cnt">'+list.length+'</span></h4>'
      +(list.length? list.map(ticketHtml).join("") : '<div class="kempty">'+c.empty+'</div>')
      +'</section>';
  }).join("");
  return html+'</div>';
}

/* ============ pantalla camarero ============ */
function viewCamarero(){
  var me=primaryWaiter();
  var ready=S.orders.filter(function(o){return o.status==="listo";}).sort(function(a,b){return a.at-b.at;});
  var bills=Object.keys(S.tables).map(function(k){return S.tables[k];}).filter(function(t){return t.state==="cuenta";});
  var occupied=Object.keys(S.tables).map(function(k){return S.tables[k];}).filter(function(t){return t.state!=="libre";});
  var html='<div class="whead"><div class="whead-main">'
    +'<div class="whead-brand"><img class="whead-logo" src="'+esc(menuMasterLogoUrl)+'" alt="">'
    +'<span class="whead-brand-name">MenuMaster<span>Soft</span></span></div>'
    +'<span class="whead-divider" aria-hidden="true"></span>'
    +'<div class="whead-greeting"><h3>Hola, '+esc(me.name)+'</h3><p>Tu zona: '+esc(me.zone)+' · turno de tarde</p></div></div>'
    +'<div class="waiter-head-actions">'+soundAlertButtonHtml("camarero")+'<span class="avatar">'+esc(me.name.slice(0,1))+'</span></div></div>';

  /* entregar */
  html+='<section class="wsec"><h4>'+icon("bell",15)+' Para entregar <span class="cnt">'+ready.length+'</span></h4>';
  if(ready.length){
    html+=ready.map(function(o){
      return '<article class="ready-card"><div class="rhead"><span class="mesa">Mesa '+o.table+'</span>'
        +'<span class="pill green">Listo hace '+elapsed(o.at)+'</span></div>'
        +'<ul>'+o.items.map(function(it){return '<li><span class="tq">'+it.qty+'×</span> '+esc(orderItemName(it))+'</li>';}).join("")+'</ul>'
        +'<button type="button" class="btn btn-palm" data-action="deliver" data-id="'+o.id+'">'+icon("check")+'Entregado en la mesa '+o.table+'</button></article>';
    }).join("");
  } else {
    html+='<div class="empty"><span class="eic">'+icon("tray")+'</span><b>Nada en el pase</b>Cuando cocina marque un plato listo, te avisará aquí con un sonido.</div>';
  }
  html+='</section>';

  /* tomar pedido */
  html+='<section class="wsec"><h4>'+icon("note",15)+' Tomar un pedido</h4>';
  if(!me.perms.pedidos){
    html+='<div class="perm-note">'+icon("lock")+'<span>No tienes permiso para tomar pedidos. El administrador puede activártelo en Equipo y permisos.</span></div>';
  } else if(!S.wOpen){
    html+='<button type="button" class="btn btn-sea take-btn" data-action="w-open">'+icon("plus")+'Tomar pedido a una mesa</button>'
      +'<p style="color:var(--muted);font-size:13.5px;margin:10px 2px 0;line-height:1.45">Para clientes que prefieren pedirte a ti en vez de usar el QR. El pedido llega a cocina igual de rápido.</p>';
  } else {
    var dishes=MENU.filter(function(d){return S.wCat==="Todo"||d.cat===S.wCat;});
    html+='<div class="order-panel"><h5>¿Para qué mesa?</h5><div class="tchips">'
      + Object.keys(S.tables).map(function(k){
          var t=S.tables[k];
          var dot=t.state==="libre"?"#c3cfe4":t.state==="cuenta"?"var(--mango)":"var(--sea)";
          return '<button type="button" class="tchip'+(S.wTable===t.n?" sel":"")+'" data-action="w-table" data-n="'+t.n+'" aria-pressed="'+(S.wTable===t.n)+'"><i style="background:'+dot+'"></i>Mesa '+t.n+'</button>';
        }).join("")
      +'</div>'
      + catsHtml(S.wCat,"w-cat")
      +'<div class="menu">'+dishes.map(function(d){return dishHtml(d,S.wCart,"w-");}).join("")+'</div>'
      +'<input class="inp note-in" id="wNoteInput" type="text" maxlength="90" placeholder="Nota para cocina…" value="'+esc(S.wNote)+'">'
      +'<button type="button" class="btn btn-coral" style="width:100%;margin-top:14px;padding:15px" data-action="w-send" '+(cartCount(S.wCart)?"":"disabled")+'>'
      +icon("send")+'Enviar a cocina · mesa '+S.wTable+(cartCount(S.wCart)?' · '+eur(cartTotal(S.wCart)):"")+'</button>'
      +'<button type="button" class="btn btn-line" style="width:100%;margin-top:10px" data-action="w-close">Cancelar</button>'
      +'</div>';
  }
  html+='</section>';

  /* cuentas */
  html+='<section class="wsec"><h4>'+icon("receipt",15)+' Cuentas pedidas <span class="cnt">'+bills.length+'</span></h4>';
  if(bills.length){
    html+=bills.map(function(t){
      return '<article class="bill-card"><div class="brow"><div><span class="mesa">Mesa '+t.n+'</span><p>Lleva el datáfono · '+t.guests+' personas</p></div>'
        +'<span class="amt">'+eur(tableDue(t.n))+'</span></div>'
        +(me.perms.cobrar
          ? '<button type="button" class="btn btn-palm" data-action="charge" data-n="'+t.n+'">'+icon("card")+'Cobrado con datáfono · liberar mesa</button>'
          : '<div class="perm-note" style="margin-top:12px">'+icon("lock")+'<span>No tienes permiso para cobrar; avisa a la encargada o al administrador.</span></div>')
        +'</article>';
    }).join("");
  } else {
    html+='<p style="color:var(--muted);font-size:14px;margin:0 0 6px">Ninguna mesa ha pedido la cuenta todavía.</p>';
  }
  html+='</section>';

  html+='<section class="wsec"><h4>'+icon("users",15)+' Mesas en servicio</h4><div class="mini-tables">'
    + (occupied.length? occupied.map(function(t){
        var color=t.state==="cuenta"?"var(--mango)":"var(--sea)";
        var due=tableDue(t.n);
        return '<span class="mini-t"><i style="background:'+color+'"></i>Mesa '+t.n+' · '+(due>0?eur(due)+" por pagar":"pagado")+'</span>';
      }).join("") : '<span style="color:var(--muted);font-size:14px">Todas las mesas están libres.</span>')
    +'</div></section>';
  if(S.wOpen && cartCount(S.wCart)>0){
    html+='<div class="cartbar"><button type="button" class="btn btn-coral" data-action="w-send">'
      +'<span>Enviar a cocina · mesa '+S.wTable+'</span><span class="mono">'+eur(cartTotal(S.wCart))+'</span></button></div>';
  }
  return html;
}

/* ============ pantalla administrador ============ */
var ADMIN_TABS=[
  {id:"salon",  label:"Salón y mesas",    icon:"grid"},
  {id:"carta",  label:"Carta y precios",  icon:"menu"},
  {id:"ventas", label:"Ventas del día",   icon:"chart"},
  {id:"equipo", label:"Equipo y permisos",icon:"users"},
  {id:"ubicacion",label:"Ubicación",      icon:"mapPin"},
  {id:"importar",label:"Importar carta",   icon:"menu"}
];
function viewAdmin(){
  var tables=Object.keys(S.tables).map(function(k){return S.tables[k];});
  var occupied=tables.filter(function(t){return t.state!=="libre";});
  var html='<div class="ahead"><div><h3>Panel de '+esc(RESTAURANT.name)+'</h3><p>Mesas, carta y precios, ventas del día y equipo con sus permisos.</p></div>'
    +'<span class="pill green"><span style="width:8px;height:8px;border-radius:50%;background:var(--palm);display:inline-block"></span> Servicio abierto</span></div>';
  html+='<div class="atabs" role="tablist" aria-label="Secciones del administrador">'
    + ADMIN_TABS.map(function(t){
        return '<button type="button" class="atab'+(S.adminTab===t.id?" active":"")+'" data-action="admin-tab" data-tab="'+t.id+'" role="tab" aria-selected="'+(S.adminTab===t.id)+'">'+icon(t.icon)+t.label+'</button>';
      }).join("")+'</div>';
  html+='<div class="astats">'
    +'<div class="astat"><small>Mesas ocupadas</small><b>'+occupied.length+'/'+RESTAURANT.tableCount+'</b></div>'
    +'<div class="astat"><small>Pedidos en curso</small><b>'+activeOrders().length+'</b></div>'
    +'<div class="astat"><small>Ventas de hoy</small><b>'+eur(S.sales)+'</b><span class="delta">▲ 12% frente a ayer</span></div>'
    +'<div class="astat"><small>Ticket medio</small><b>'+eur(S.sales/Math.max(1,S.ordersToday))+'</b></div>'
    +'</div>';
  if(S.adminTab==="salon")  html+=adminSalon(tables);
  if(S.adminTab==="carta")  html+=adminCarta();
  if(S.adminTab==="ventas") html+=adminVentas();
  if(S.adminTab==="equipo") html+=adminEquipo();
  if(S.adminTab==="ubicacion") html+=adminUbicacion();
  if(S.adminTab==="importar") html+=adminImportarCarta();
  return html;
}
function adminSalon(tables){
  var sel=S.tables[S.selectedTable];
  var html='<div class="agrid"><section class="panel"><h4>Plano de mesas</h4><p class="phint">Toca una mesa para ver su cuenta y su QR. Las mesas que pagan desde el móvil se liberan solas.</p>'
    +'<div class="legend"><span><i style="background:#c3cfe4"></i>Libre</span><span><i style="background:var(--sea)"></i>Ocupada</span><span><i style="background:var(--mango)"></i>Pidió la cuenta</span></div>'
    +'<div class="floor">'
    + tables.map(function(t){
        var sub = t.state==="libre" ? "Libre" : t.guests+" personas · "+elapsed(t.since);
        var due=tableDue(t.n);
        var tot = t.state==="libre" ? "" : '<span class="tt">'+(due>0?eur(due)+" por pagar":"Pagado ✓")+'</span>';
        return '<button type="button" class="table-t '+t.state+(S.selectedTable===t.n?" sel":"")+'" data-action="select-table" data-n="'+t.n+'" aria-pressed="'+(S.selectedTable===t.n)+'" aria-label="Mesa '+t.n+', '+sub+'">'
          +'<span class="tn">'+t.n+'<i></i></span><small>'+sub+'</small>'+tot+'</button>';
      }).join("")
    +'</div></section>';
  var selOrders=tableOrders(sel.n), due=tableDue(sel.n);
  var qrUrl=tableQrUrl(sel.n);
  var qrMarkup=qrSvg(sel.n,qrUrl);
  var qrDownloadUrl="data:image/svg+xml;charset=utf-8,"+encodeURIComponent(qrMarkup);
  html+='<section class="panel detail"><h4>Mesa '+sel.n+'</h4><p class="phint">'
    +(sel.state==="libre" ? "Libre y lista para el siguiente cliente." :
      sel.state==="cuenta" ? "Ha pedido la cuenta. Cobra para liberarla." :
      due===0 ? "En servicio y ya pagó desde el móvil." :
      "En servicio desde hace "+elapsed(sel.since)+".")+'</p>'
    +'<div class="qrbox">'+qrMarkup+'<div class="qr-info"><b>QR de la mesa '+sel.n+'</b><span>'+esc(qrUrl)+'</span>'
    +'<span class="qr-state">'+(sel.sessionActive?"Sesión activa: entrega el PIN temporal al cliente.":"Sin sesión activa: no se aceptan pedidos.")+'</span>'
    +'<button type="button" class="btn btn-line" data-action="open-table-session" data-n="'+sel.n+'">'+(sel.sessionActive?"Generar un PIN nuevo":"Abrir sesión y generar PIN")+'</button>'
    +(S.tablePins[sel.n]?'<span class="table-session-pin">PIN: '+esc(S.tablePins[sel.n])+'</span>':"")
    +'<a class="qr-download" href="'+qrDownloadUrl+'" download="menumaster-'+esc(RESTAURANT.id)+'-mesa-'+sel.n+'.svg">Descargar QR para imprimir</a></div></div>';
  if(selOrders.length){
    html+=selOrders.map(function(o){
      return o.items.map(function(it){
        return '<div class="dline"><span><span class="dq">'+it.qty+'×</span> '+esc(orderItemName(it))+'</span><span class="dp">'+eur(orderItemPrice(it)*it.qty)+'</span></div>';
      }).join("")+'<div class="dline" style="color:var(--muted);font-size:12.5px"><span>'+o.id+' · '+clock(o.at)+' · '+(o.source==="camarero"?"camarero":"QR")+'</span>'
        +'<span><span class="pill '+(o.status==="entregado"?"grey":o.status==="listo"?"green":o.status==="preparando"?"amber":"red")+'">'+statusLabel(o.status)+'</span> '
        +'<span class="pill '+(o.paid?"green":"amber")+'">'+(o.paid?"Pagado":"Por pagar")+'</span></span></div>';
    }).join("");
    html+='<div class="total-row"><span>Por cobrar</span><span>'+eur(due)+'</span></div>';
    if(due>0) html+='<button type="button" class="btn btn-palm" data-action="charge" data-n="'+sel.n+'">'+icon("card")+'Cobrar '+eur(due)+' y liberar mesa</button>';
    else html+='<button type="button" class="btn btn-palm" data-action="free" data-n="'+sel.n+'">'+icon("check")+'Liberar mesa (ya pagó)</button>';
    html+='<button type="button" class="btn btn-line" data-action="free" data-n="'+sel.n+'">Liberar sin cobrar</button>';
  } else {
    html+='<div class="empty" style="padding:20px 10px"><span class="eic">'+icon("qr")+'</span><b>Sin pedidos</b>Abre una sesión, comparte el PIN solo con los clientes de la mesa y podrán pedir al escanear el QR.</div>';
  }
  return html+'</section></div>';
}
function adminCarta(){
  var html='<div class="apad"><section class="panel"><h4>Carta y precios</h4>'
    +'<p class="phint">Cambia precios, disponibilidad e imágenes. Las fotos de la carta se cargan desde las URL guardadas para cada plato.</p>'
    +'<div class="avail-grid">'
    + MENU.map(function(d){
        var on=!S.unavailable[d.id];
        return '<div class="avail-item"><div class="avail-row"><span><span class="an">'+esc(d.name)+'</span><span class="acat">'+esc(d.cat)+(on?"":" · agotado")+'</span></span>'
          +'<span class="price-ctl"><button type="button" data-action="price" data-id="'+d.id+'" data-d="-0.5" aria-label="Bajar el precio de '+esc(d.name)+'">−</button>'
          +'<span class="pv">'+eur(d.price)+'</span>'
          +'<button type="button" data-action="price" data-id="'+d.id+'" data-d="0.5" aria-label="Subir el precio de '+esc(d.name)+'">+</button></span>'
          +'<button type="button" class="switch'+(on?" on":"")+'" data-action="toggle-dish" data-id="'+d.id+'" role="switch" aria-checked="'+on+'" aria-label="'+esc(d.name)+' disponible"></button></div>'
          +'<div class="dish-image-editor"><input class="inp" id="dishImage-'+esc(d.id)+'" type="url" maxlength="2048" value="'+esc(d.imageUrl||"")+'" placeholder="https://... URL de imagen" aria-label="URL de imagen para '+esc(d.name)+'">'
          +'<button type="button" class="btn btn-line" data-action="set-image-url" data-id="'+esc(d.id)+'">Guardar URL</button></div></div>';
      }).join("")
    +'</div></section>'
    +'<section class="panel"><h4>Añadir un plato</h4><p class="phint">Aparecerá en la carta del cliente con la etiqueta «Nuevo». La URL de imagen es opcional.</p>'
    +'<div class="add-form">'
    +'<div><label for="newDishName">Nombre del plato</label><input class="inp" id="newDishName" type="text" maxlength="48" placeholder="Ej.: Arroz de camarón"></div>'
    +'<div><label for="newDishImageUrl">URL de imagen</label><input class="inp" id="newDishImageUrl" type="url" maxlength="2048" placeholder="https://..."></div>'
    +'<div><label for="newDishPrice">Precio (€)</label><input class="inp" id="newDishPrice" type="number" min="0.5" step="0.5" placeholder="9,50"></div>'
    +'<div><label for="newDishCat">Categoría</label><select class="inp" id="newDishCat">'
    + CATS.slice(1).map(function(c){return '<option value="'+c+'">'+c+'</option>';}).join("")
    +'</select></div>'
    +'<button type="button" class="btn btn-coral" data-action="add-dish">'+icon("plus")+'Añadir</button>'
    +'</div></section></div>';
  return html;
}
function barsHtml(data, colors){
  var keys=Object.keys(data);
  var max=Math.max.apply(null,keys.map(function(k){return data[k];}).concat([1]));
  return keys.map(function(k,i){
    var pct=Math.round(data[k]/max*100);
    return '<div class="bar-row"><span class="bl">'+esc(k)+'</span>'
      +'<span class="bar-track"><span class="bar-fill" style="display:block;width:'+pct+'%;background:'+colors[i%colors.length]+'"></span></span>'
      +'<span class="bv">'+eur(data[k])+'</span></div>';
  }).join("");
}
function adminVentas(){
  var colors=["#0e7c5b","#e8502f","#0e86a8","#ffb627","#c2255c"];
  var html='<div class="apad">'
    +'<section class="panel"><h4>Resumen de hoy</h4><p class="phint">Se actualiza con cada cobro: desde el móvil del cliente, con datáfono o en efectivo.</p>'
    +'<div class="astats" style="padding:4px 0 6px">'
    +'<div class="astat"><small>Ventas de hoy</small><b>'+eur(S.sales)+'</b></div>'
    +'<div class="astat"><small>Pedidos de hoy</small><b>'+S.ordersToday+'</b></div>'
    +'<div class="astat"><small>Mesas cobradas</small><b>'+S.tablesFreed+'</b></div>'
    +'<div class="astat"><small>Ticket medio</small><b>'+eur(S.sales/Math.max(1,S.ordersToday))+'</b></div>'
    +'</div></section>'
    +'<section class="panel"><h4>Ventas por categoría</h4><p class="phint">Qué parte de la carta está vendiendo más hoy.</p>'
    + barsHtml(S.catSales, colors) +'</section>'
    +'<section class="panel"><h4>Cómo pagan los clientes</h4><p class="phint">Cada vez más gente paga desde el móvil, al pedir o al pedir la cuenta.</p>'
    + barsHtml(S.methodSales, colors) +'</section>'
    +'<section class="panel"><h4>Últimos cobros</h4><p class="phint">Registro de pagos del día, del más reciente al más antiguo.</p>'
    + S.payments.slice(0,8).map(function(p){
        return '<div class="pay-row"><span><b>Mesa '+p.table+'</b><small>'+clock(p.at)+' · '+esc(p.method)+'</small></span><span class="pv2">'+eur(p.amount)+'</span></div>';
      }).join("")
    +'</section></div>';
  return html;
}
var PERMS=[
  {id:"pedidos", label:"Tomar pedidos"},
  {id:"cobrar",  label:"Cobrar mesas"},
  {id:"carta",   label:"Editar la carta"}
];
function adminEquipo(){
  var html='<div class="apad"><section class="panel"><h4>Equipo y permisos</h4>'
    +'<p class="phint">Cada camarero tiene un código individual de seis cifras para abrir su pantalla. Los códigos aparecen junto al nombre y solo son visibles desde esta administración.</p>'
    +'<div class="staff-grid">'
    + S.staff.map(function(p,idx){
        var initials=p.name.slice(0,1);
        return '<article class="staff-card"><div class="staff-head"><span class="avatar" style="background:'+p.color+'">'+initials+'</span>'
          +'<div><b>'+esc(p.name)+'</b><span>'+esc(p.role)+' · '+esc(p.zone)+'</span>'
          +(p.accessCode?'<span class="staff-access-code">Código personal <code>'+esc(p.accessCode)+'</code></span>':"")
          +'</div></div>'
          + PERMS.map(function(perm){
              var on=!!p.perms[perm.id];
              return '<div class="perm-row"><span>'+perm.label+'</span>'
                +'<button type="button" class="switch'+(on?" on":"")+'" data-action="perm" data-idx="'+idx+'" data-perm="'+perm.id+'" role="switch" aria-checked="'+on+'" aria-label="'+perm.label+': '+esc(p.name)+'" '+(p.locked?"disabled":"")+'>'+'</button></div>';
            }).join("")
          +(p.locked? '<p style="font-size:12.5px;color:var(--muted);margin:10px 0 0">El administrador siempre tiene todos los permisos.</p>' : "")
          +'</article>';
      }).join("")
    +'</div></section>'
    +'<section class="panel"><h4>Añadir al equipo</h4><p class="phint">Los camareros y encargados reciben un código individual de seis cifras al guardarlos.</p>'
    +'<div class="add-staff">'
    +'<div><label for="newStaffName" style="font-size:12.5px;font-weight:800;color:var(--muted);display:block;margin-bottom:6px">Nombre</label><input class="inp" id="newStaffName" type="text" maxlength="30" placeholder="Ej.: Valentina"></div>'
    +'<div><label for="newStaffRole" style="font-size:12.5px;font-weight:800;color:var(--muted);display:block;margin-bottom:6px">Puesto</label><select class="inp" id="newStaffRole"><option>Camarera</option><option>Camarero</option><option>Encargada</option><option>Cocina</option></select></div>'
    +'<button type="button" class="btn btn-coral" data-action="add-staff">'+icon("plus")+'Añadir</button>'
    +'</div></section></div>';
  return html;
}
function adminUbicacion(){
  var latitude=RESTAURANT.latitude===null||RESTAURANT.latitude===undefined?"":String(RESTAURANT.latitude);
  var longitude=RESTAURANT.longitude===null||RESTAURANT.longitude===undefined?"":String(RESTAURANT.longitude);
  return '<div class="apad"><section class="panel"><h4>Ubicación del restaurante</h4>'
    +'<p class="phint">Guarda coordenadas confirmadas para mostrar este local en el mapa público. Se usa OpenStreetMap.</p>'
    +'<div class="add-form location-form">'
    +'<div><label for="restaurantLatitude">Latitud</label><input class="inp" id="restaurantLatitude" type="number" min="-90" max="90" step="any" value="'+esc(latitude)+'" placeholder="40.428977"></div>'
    +'<div><label for="restaurantLongitude">Longitud</label><input class="inp" id="restaurantLongitude" type="number" min="-180" max="180" step="any" value="'+esc(longitude)+'" placeholder="-3.645443"></div>'
    +'<button type="button" class="btn btn-palm" data-action="save-location">Guardar ubicación</button>'
    +(latitude!==""&&longitude!==""?'<button type="button" class="btn btn-line" data-action="clear-location">Quitar del mapa</button>':"")
    +'</div>'
    +(latitude!==""&&longitude!==""?'<p class="location-state">Este restaurante está visible en el mapa.</p>':'<p class="location-state">Este restaurante no aparece en el mapa hasta guardar su ubicación.</p>')
    +'</section></div>';
}
function adminImportarCarta(){
  var state=S.menuImport;
  var html='<div class="apad"><section class="panel"><h4>Importar platos desde la API</h4>'
    +'<p class="phint">Consulta la API configurada para este restaurante y revisa la carta antes de importarla. Los platos importados se añaden o actualizan; los platos creados manualmente no se eliminan.</p>';
  if(state.checking){
    html+='<p class="location-state" role="status">Comprobando si hay una API configurada...</p>';
  }else if(!state.status && state.error){
    html+='<p class="staff-login-error" role="alert">'+esc(state.error)+'</p>'
      +'<button type="button" class="btn btn-line" data-action="menu-import-check">Volver a comprobar</button>';
  }else if(!state.status){
    html+='<button type="button" class="btn btn-palm" data-action="menu-import-check">Comprobar API del restaurante</button>';
  }else if(!state.status.available){
    html+='<p class="location-state">No hay una API de carta configurada para '+esc(RESTAURANT.name)+'. Si el restaurante dispone de una API de productos, se puede configurar para habilitar la importación.</p>';
  }else{
    html+='<p class="location-state">API disponible para '+esc(state.status.sourceName)+'. La consulta no modifica la carta.</p>';
    if(state.result){
      html+='<p class="location-state" role="status">Importación completada: '+state.result.created+' platos añadidos y '+state.result.updated+' actualizados ('+state.result.active+' disponibles en origen).</p>';
    }
    if(state.preview){
      html+='<div class="import-summary"><b>'+state.preview.total+' platos encontrados</b>'
        +'<span>'+state.preview.active+' disponibles · '+state.preview.categoryCount+' categorías</span>'
        +'<span>'+state.preview.willCreate+' nuevos · '+state.preview.willUpdate+' se actualizarán</span></div>'
        +'<ul class="import-categories">'+state.preview.categories.map(function(category){return '<li>'+esc(category)+'</li>';}).join("")+'</ul>'
        +'<ul class="import-products" aria-label="Muestra de platos encontrados">'
        +state.preview.samples.map(function(product){return '<li><span><b>'+esc(product.name)+'</b><small>'+esc(product.category)+'</small></span><strong>'+eur(product.price)+'</strong></li>';}).join("")
        +'</ul>'
        +'<p class="phint">Al confirmar, se actualizarán los productos vinculados a esta API. No se borrarán los demás platos ni los pedidos existentes.</p>';
    }
    if(state.error) html+='<p class="staff-login-error" role="alert">'+esc(state.error)+'</p>';
    html+='<div class="import-actions">'
      +'<button type="button" class="btn btn-line" data-action="menu-import-preview" '+(state.loading?'disabled':'')+'>'+(state.loading==='preview'?'Consultando...':'Consultar platos')+'</button>'
      +(state.preview?'<button type="button" class="btn btn-palm" data-action="menu-import-run" '+(state.loading?'disabled':'')+'>'+(state.loading==='import'?'Importando...':'Importar / actualizar platos')+'</button>':'')
      +'</div>';
  }
  return html+'</section></div>';
}
function loadMenuImportStatus(){
  if(S.adminTab!=="importar" || S.menuImport.checking || S.menuImport.status) return;
  S.menuImport.checking=true;
  S.menuImport.error="";
  render();
  fetch(menuImportApiUrl+"?restaurantId="+encodeURIComponent(RESTAURANT.id),{cache:"no-store"}).then(function(response){
    return response.json().then(function(data){
      if(!response.ok) throw new Error(data.error||"No se pudo comprobar la API del restaurante.");
      return data;
    });
  }).then(function(data){
    S.menuImport.status=data;
    S.menuImport.checking=false;
    render();
  }).catch(function(error){
    S.menuImport.checking=false;
    S.menuImport.error=error.message;
    render();
  });
}
function runMenuImport(action){
  if(S.adminTab!=="importar" || S.menuImport.loading) return;
  if(action!=="preview" && action!=="import"){
    console.error("Operación de importación no válida:",action);
    return;
  }
  if(action==="import" && !S.menuImport.preview) return;
  S.menuImport.loading=action;
  S.menuImport.error="";
  render();
  fetch(menuImportApiUrl,{
    method:"POST",
    headers:{"Content-Type":"application/json","X-CSRF-Token":staffCsrfToken},
    body:JSON.stringify({action:action,restaurantId:RESTAURANT.id})
  }).then(function(response){
    return response.json().then(function(data){
      if(!response.ok) throw new Error(data.error||"No se pudo consultar la API del restaurante.");
      return data;
    });
  }).then(function(data){
    S.menuImport.loading=false;
    if(action==="preview"){
      S.menuImport.preview=data.preview;
      S.menuImport.status={available:true,sourceName:data.sourceName};
    }else{
      S.menuImport.result=data;
      S.menuImport.preview=null;
      syncRestaurantData();
      toast(data.created+" platos añadidos y "+data.updated+" actualizados en la carta de "+RESTAURANT.name+".");
    }
    render();
  }).catch(function(error){
    S.menuImport.loading=false;
    S.menuImport.error=error.message;
    render();
  });
}

/* ============ render general ============ */
var VIEWS={cliente:viewCliente, cocina:viewCocina, camarero:viewCamarero, admin:viewAdmin};
function restoreMenu(){
  MENU = JSON.parse(JSON.stringify(BASE_MENU));
  dishById = {};
  MENU.forEach(function(d){ dishById[d.id]=d; });
}
function render(){
  var y=window.scrollY;
  renderRoles(); renderSteps(); renderTech(); renderLog();
  var logout=document.getElementById("staffLogoutButton");
  if(logout) logout.hidden=!staffAuthenticated;
  var role=ROLES.filter(function(r){return r.id===S.role;})[0];
  var dev=document.getElementById("device");
  dev.className="device "+role.device;
  var baseUrl="menumastersoft.com/"+RESTAURANT.id;
  document.getElementById("chromeUrl").textContent=role.id==="cliente"
    ? baseUrl+"/mesa/"+RESTAURANT.defaultTableId : baseUrl+"/"+role.id;
  document.getElementById("chromeClock").textContent=clock(Date.now());
  var scr=document.getElementById("screen");
  scr.className="screen"+(S.role==="cocina"?" dark":"")+(screenFullscreenFallback?" screen-fullscreen-fallback":"");
  scr.setAttribute("aria-labelledby","tab-"+role.id);
  scr.innerHTML=S.role!=="cliente"&&!staffAuthenticated?staffLoginHtml():VIEWS[S.role]();
  scr.insertAdjacentHTML("beforeend",screenFullscreenButtonHtml());
  var note=document.getElementById("noteInput");
  if(note){ note.addEventListener("input",function(){ S.note=note.value; }); }
  var wnote=document.getElementById("wNoteInput");
  if(wnote){ wnote.addEventListener("input",function(){ S.wNote=wnote.value; }); }
  window.scrollTo(0,y);
}

/* ============ acciones ============ */
function findOrder(id){ return S.orders.filter(function(o){return o.id===id;})[0]; }
function freeTable(n){
  S.orders=S.orders.filter(function(o){return o.table!==n;});
  S.tables[n]={n:n,state:"libre",guests:0,since:null,sessionActive:false};
  delete S.tablePins[n];
  S.tablesFreed+=1;
  if(n===RESTAURANT.defaultTableId){ S.flags.freed=true; S.cart={}; S.note=""; S.sheet=null; }
}
function occupyIfFree(n, guests){
  if(S.tables[n].state==="libre"){ S.tables[n]={n:n,state:"ocupada",guests:guests||2,since:Date.now()}; }
}
function methodLabel(){ return S.payMethod==="bizum" ? "Bizum · móvil" : "Tarjeta · móvil"; }

document.getElementById("roles").addEventListener("keydown",function(ev){
  var tab=ev.target.closest('[role="tab"]');
  if(!tab) return;
  var current=ROLES.findIndex(function(role){return role.id===tab.getAttribute("data-role");});
  var next=current;
  if(ev.key==="ArrowRight") next=(current+1)%ROLES.length;
  else if(ev.key==="ArrowLeft") next=(current-1+ROLES.length)%ROLES.length;
  else if(ev.key==="Home") next=0;
  else if(ev.key==="End") next=ROLES.length-1;
  else return;
  ev.preventDefault();
  S.role=ROLES[next].id;
  S.sheet=null;
  render();
  document.getElementById("tab-"+S.role).focus();
});

document.addEventListener("input",function(ev){
  if(ev.target.id==="tablePinInput") S.tablePinInput=ev.target.value;
});

document.addEventListener("submit",function(ev){
  if(ev.target.id==="staffLoginForm"){
    ev.preventDefault();
    staffLoginError="";
    fetch(staffAuthApiUrl,{
      method:"POST",
      headers:{"Content-Type":"application/json"},
      body:JSON.stringify(dedicatedWaiterPanel
        ?{action:"login_waiter",restaurantId:RESTAURANT.id,code:document.getElementById("staffAccessKey").value}
        :{action:"login",key:document.getElementById("staffAccessKey").value})
    }).then(function(response){
      return response.json().then(function(data){
        if(!response.ok) throw new Error(data.error||"No se pudo iniciar sesión.");
        return data;
      });
    }).then(function(data){
      staffAuthenticated=true;
      staffAccessType=data.accessType||"shared";
      staffCsrfToken=data.csrfToken;
      if(staffAccessType==="waiter"){
        dedicatedWaiterPanel=true;
        S.role="camarero";
        document.body.classList.add("panel-only");
      }
      staffLoginVisibleKey="";
      document.activeElement.blur();
      render();
      syncRestaurantData();
    }).catch(function(error){
      staffLoginError=error.message;
      render();
    });
  } else if(ev.target.id==="tablePinForm"){
    ev.preventDefault();
    verifyTablePin(RESTAURANT.defaultTableId,S.tablePinInput.trim());
  }
});

document.addEventListener("fullscreenchange",updateScreenFullscreenButton);

document.addEventListener("click",function(ev){
  var el=ev.target.closest("[data-action]");
  if(!el) return;
  var a=el.getAttribute("data-action");
  var mainTable=RESTAURANT.defaultTableId;

  if(a==="toggle-screen-fullscreen"){ toggleScreenFullscreen(); }
  else if(a==="role"){ S.role=el.getAttribute("data-role"); S.sheet=null; render(); document.getElementById("tab-"+S.role).focus(); }
  else if(a==="reset"){ restoreMenu(); initState(); render(); toast("Demo reiniciada. Empieza pidiendo como cliente en la mesa "+mainTable+"."); }
  else if(a==="staff-logout"){
    fetch(staffAuthApiUrl,{
      method:"POST",
      headers:{"Content-Type":"application/json","X-CSRF-Token":staffCsrfToken},
      body:JSON.stringify({action:"logout"})
    }).then(function(response){
      return response.json().then(function(data){
        if(!response.ok) throw new Error(data.error||"No se pudo cerrar la sesión.");
        return data;
      });
    }).then(function(){
      staffAuthenticated=false;
      staffAccessType="none";
      staffCsrfToken="";
      staffLoginVisibleKey="";
      render();
      checkStaffAuth();
      toast("Sesión del personal cerrada.");
    }).catch(function(error){
      toast(error.message);
      console.error(error);
    });
  }
  else if(a==="open-table-session"){
    openTableSession(parseInt(el.getAttribute("data-n"),10));
  }
  else if(a==="enable-sound-alerts"){
    enableSoundAlerts();
  }
  else if(a==="cat"){ S.cat=el.getAttribute("data-cat"); render(); }
  else if(a==="add"){ var id=el.getAttribute("data-id"); S.cart[id]=(S.cart[id]||0)+1; render(); }
  else if(a==="sub"){ var id2=el.getAttribute("data-id"); S.cart[id2]--; if(S.cart[id2]<=0) delete S.cart[id2]; render(); }
  else if(a==="open-cart"){ S.sheet="cart"; render(); }
  else if(a==="open-bill"){ S.sheet="bill"; render(); }
  else if(a==="close-sheet"){ S.sheet=null; render(); }
  else if(a==="close-sheet-bg"){ if(ev.target===el){ S.sheet=null; render(); } }
  else if(a==="pay-choice"){ S.payChoice=el.getAttribute("data-c"); render(); }
  else if(a==="pay-method"){ S.payMethod=el.getAttribute("data-m"); render(); }
  else if(a==="send"){
    if(!getTableSessionToken(mainTable)){
      toast("Introduce primero el PIN temporal que te dio el camarero.");
      return;
    }
    var items=Object.keys(S.cart).map(function(k){return {id:k,qty:S.cart[k]};});
    if(!items.length) return;
    var payNow = S.payChoice==="ahora";
    var o=mkOrder(mainTable,items,"nuevo",0,S.note.trim(),payNow,"cliente");
    S.orders.push(o); S.ordersToday+=1;
    occupyIfFree(mainTable,2);
    if(payNow){
      recordPayment(mainTable, orderTotal(o), methodLabel(), [o]);
      if(tableDue(mainTable)===0) S.flags.bill=true;
      addLog("<b>Mesa "+mainTable+"</b> pidió y pagó al momento ("+eur(orderTotal(o))+" · "+methodLabel()+")","sea");
    } else {
      addLog("<b>Mesa "+mainTable+"</b> ha enviado el pedido "+o.id+" a cocina ("+eur(orderTotal(o))+", paga al final)","orange");
    }
    S.cart={}; S.note=""; S.sheet=null; S.flags.ordered=true;
    render();
    toast(payNow
      ? "Pagado y enviado a cocina. Mira la pantalla de Cocina: ya está en «Entran»."
      : "Pedido enviado. Pagarás al final; ahora mira la pantalla de Cocina.");
    saveOrderToServer({
      restaurantId:RESTAURANT.id,
      tableNumber:mainTable,
      items:items,
      note:o.note,
      paymentTiming:payNow?"ahora":"final",
      paymentMethod:S.payMethod,
      source:"cliente"
    },o);
  }
  else if(a==="pay-bill"){
    if(!getTableSessionToken(mainTable)){
      toast("Introduce primero el PIN temporal que te dio el camarero.");
      return;
    }
    var unpaid=tableOrders(mainTable).filter(function(o){return !o.paid;});
    var due=tableDue(mainTable);
    unpaid.forEach(function(o){ o.paid=true; });
    recordPayment(mainTable, due, methodLabel(), unpaid);
    S.tables[mainTable].state="ocupada";
    S.flags.bill=true; S.sheet=null;
    addLog("<b>Mesa "+mainTable+"</b> pagó la cuenta desde el móvil ("+eur(due)+" · "+methodLabel()+")","sea");
    render();
    toast("Cuenta pagada desde el móvil. Al iros, la mesa se libera con un toque.");
    saveDemoAction({action:"pay_table",tableNumber:mainTable,paymentMethod:S.payMethod,releaseTable:false});
  }
  else if(a==="bill-waiter"){
    if(!getTableSessionToken(mainTable)){
      toast("Introduce primero el PIN temporal que te dio el camarero.");
      return;
    }
    S.tables[mainTable].state="cuenta"; S.flags.bill=true; S.sheet=null;
    addLog("<b>Mesa "+mainTable+"</b> ha pedido la cuenta ("+eur(tableDue(mainTable))+")","orange");
    render();
    toast("Cuenta pedida. El camarero y el administrador ya lo ven.");
    saveDemoAction({action:"request_bill",tableNumber:mainTable});
  }
  else if(a==="leave"){
    freeTable(mainTable);
    addLog("<b>Mesa "+mainTable+"</b> se ha ido pagando desde el móvil: mesa liberada sola","green");
    render();
    toast("Mesa "+mainTable+" libre para el siguiente cliente, sin que nadie tuviera que cobrar.");
    saveDemoAction({action:"free_table",tableNumber:mainTable});
  }
  else if(a==="kitchen-next"){
    var o2=findOrder(el.getAttribute("data-id")); if(!o2) return;
    var previousKitchenStatus=o2.status;
    if(o2.status==="nuevo"){
      o2.status="preparando";
      addLog("Cocina está preparando el pedido de la <b>mesa "+o2.table+"</b>","");
      if(o2.table===mainTable) toast("En marcha. Cuando esté, márcalo listo para avisar al camarero.");
    } else if(o2.status==="preparando"){
      o2.status="listo";
      addLog("Pedido de la <b>mesa "+o2.table+"</b> listo en el pase","green");
      if(o2.table===mainTable){ S.flags.cooked=true; toast("¡Listo! Pasa a la pantalla del Camarero para entregarlo."); }
      else toast("Mesa "+o2.table+" lista. El camarero ya tiene el aviso.");
    }
    saveOrderStatusToServer(o2,previousKitchenStatus);
    render();
  }
  else if(a==="deliver"){
    var o3=findOrder(el.getAttribute("data-id")); if(!o3) return;
    var previousDeliveryStatus=o3.status;
    o3.status="entregado";
    addLog("Camarero ha entregado el pedido en la <b>mesa "+o3.table+"</b>","green");
    if(o3.table===mainTable){
      S.flags.delivered=true;
      toast(tableDue(mainTable)>0
        ? "Entregado. Vuelve al Cliente y pide la cuenta para pagar."
        : "Entregado y ya estaba pagado. En Cliente puedes liberar la mesa al irte.");
    } else toast("Pedido entregado en la mesa "+o3.table+".");
    saveOrderStatusToServer(o3,previousDeliveryStatus);
    render();
  }
  /* camarero toma pedidos */
  else if(a==="w-open"){ S.wOpen=true; render(); }
  else if(a==="w-close"){ S.wOpen=false; S.wCart={}; S.wNote=""; render(); }
  else if(a==="w-table"){ S.wTable=parseInt(el.getAttribute("data-n"),10); render(); }
  else if(a==="w-cat"){ S.wCat=el.getAttribute("data-cat"); render(); }
  else if(a==="w-add"){ var wid=el.getAttribute("data-id"); S.wCart[wid]=(S.wCart[wid]||0)+1; render(); }
  else if(a==="w-sub"){ var wid2=el.getAttribute("data-id"); S.wCart[wid2]--; if(S.wCart[wid2]<=0) delete S.wCart[wid2]; render(); }
  else if(a==="w-send"){
    var witems=Object.keys(S.wCart).map(function(k){return {id:k,qty:S.wCart[k]};});
    if(!witems.length) return;
    var wo=mkOrder(S.wTable,witems,"nuevo",0,S.wNote.trim(),false,"camarero");
    S.orders.push(wo); S.ordersToday+=1;
    occupyIfFree(S.wTable,2);
    if(S.tables[S.wTable].state==="cuenta") S.tables[S.wTable].state="ocupada";
    if(S.wTable===mainTable) S.flags.ordered=true;
    addLog(esc(primaryWaiter().name)+" tomó un pedido en la <b>mesa "+S.wTable+"</b> ("+eur(orderTotal(wo))+") y ya está en cocina","sea");
    var wt=S.wTable;
    S.wCart={}; S.wNote=""; S.wOpen=false;
    render();
    toast("Pedido de la mesa "+wt+" enviado a cocina. Míralo en «Entran».");
    saveOrderToServer({
      restaurantId:RESTAURANT.id,
      tableNumber:wt,
      items:witems,
      note:wo.note,
      paymentTiming:"final",
      source:"camarero"
    },wo);
  }
  /* administrador */
  else if(a==="admin-tab"){
    S.adminTab=el.getAttribute("data-tab");
    render();
  }
  else if(a==="menu-import-check"){
    S.menuImport.status=null;
    loadMenuImportStatus();
  }
  else if(a==="menu-import-preview"){ runMenuImport("preview"); }
  else if(a==="menu-import-run"){
    if(S.menuImport.preview && window.confirm("Se añadirán o actualizarán los platos de la API. Los platos manuales y los pedidos existentes se conservarán. ¿Quieres continuar?")){
      runMenuImport("import");
    }
  }
  else if(a==="save-location"){
    var latitudeValue=document.getElementById("restaurantLatitude").value.trim();
    var longitudeValue=document.getElementById("restaurantLongitude").value.trim();
    var latitude=Number(latitudeValue);
    var longitude=Number(longitudeValue);
    if(!latitudeValue||!longitudeValue||!Number.isFinite(latitude)||!Number.isFinite(longitude)
      ||latitude < -90||latitude > 90||longitude < -180||longitude > 180){
      toast("Indica una latitud entre -90 y 90 y una longitud entre -180 y 180.");
      return;
    }
    saveDemoAction({action:"set_location",latitude:latitude,longitude:longitude}).then(function(result){
      if(!result)return;
      RESTAURANT.latitude=result.latitude;
      RESTAURANT.longitude=result.longitude;
      RESTAURANTS[RESTAURANT.id]=RESTAURANT;
      renderRestaurantMap();
      render();
      toast("Ubicación de "+RESTAURANT.name+" guardada.");
    });
  }
  else if(a==="clear-location"){
    saveDemoAction({action:"set_location",latitude:null,longitude:null}).then(function(result){
      if(!result)return;
      RESTAURANT.latitude=null;
      RESTAURANT.longitude=null;
      RESTAURANTS[RESTAURANT.id]=RESTAURANT;
      renderRestaurantMap();
      render();
      toast(RESTAURANT.name+" ya no aparece en el mapa.");
    });
  }
  else if(a==="select-table"){ S.selectedTable=parseInt(el.getAttribute("data-n"),10); render(); }
  else if(a==="charge"){
    var n=parseInt(el.getAttribute("data-n"),10);
    var unpaid2=tableOrders(n).filter(function(o){return !o.paid;});
    var due2=tableDue(n);
    unpaid2.forEach(function(o){ o.paid=true; });
    recordPayment(n, due2, "Datáfono", unpaid2);
    if(n===RESTAURANT.defaultTableId) S.flags.bill=true;
    freeTable(n);
    addLog("<b>Mesa "+n+"</b> cobrada con datáfono ("+eur(due2)+") y liberada","green");
    render();
    toast("Mesa "+n+" cobrada y libre para el siguiente cliente.");
    saveDemoAction({action:"pay_table",tableNumber:n,paymentMethod:"datafono",releaseTable:true});
  }
  else if(a==="free"){
    var n2=parseInt(el.getAttribute("data-n"),10);
    var wasDue=tableDue(n2);
    freeTable(n2);
    addLog("<b>Mesa "+n2+"</b> liberada"+(wasDue>0?" sin cobrar ("+eur(wasDue)+")":" (ya había pagado)"), wasDue>0?"red":"green");
    render();
    toast("Mesa "+n2+" liberada.");
    saveDemoAction({action:"free_table",tableNumber:n2});
  }
  else if(a==="toggle-dish"){
    var did=el.getAttribute("data-id");
    if(S.unavailable[did]){ delete S.unavailable[did]; addLog("<b>"+esc(dishById[did].name)+"</b> vuelve a la carta","green"); }
    else { S.unavailable[did]=true; delete S.cart[did]; delete S.wCart[did]; addLog("<b>"+esc(dishById[did].name)+"</b> marcado como agotado","red"); }
    render();
    saveDemoAction({action:"set_availability",itemId:did,available:!S.unavailable[did]});
  }
  else if(a==="price"){
    var pd=dishById[el.getAttribute("data-id")];
    var delta=parseFloat(el.getAttribute("data-d"));
    pd.price=Math.max(0.5, Math.round((pd.price+delta)*2)/2);
    addLog("Precio de <b>"+esc(pd.name)+"</b> actualizado a "+eur(pd.price),"sea");
    render();
    saveDemoAction({action:"set_price",itemId:pd.id,price:pd.price});
  }
  else if(a==="set-image-url"){
    var imageItemId=el.getAttribute("data-id");
    var imageUrl=document.getElementById("dishImage-"+imageItemId).value.trim();
    saveDemoAction({action:"set_image_url",itemId:imageItemId,imageUrl:imageUrl}).then(function(result){
      if(!result)return;
      dishById[imageItemId].imageUrl=imageUrl;
      render();
      toast("Imagen de «"+dishById[imageItemId].name+"» actualizada.");
    });
  }
  else if(a==="add-dish"){
    var name=document.getElementById("newDishName").value.trim();
    var imageUrl=document.getElementById("newDishImageUrl").value.trim();
    var price=parseFloat(String(document.getElementById("newDishPrice").value).replace(",","."));
    var cat=document.getElementById("newDishCat").value;
    if(!name || !(price>0)){ toast("Escribe el nombre del plato y un precio válido para añadirlo."); return; }
    if(imageUrl){
      try{
        var parsedImageUrl=new URL(imageUrl);
        if(parsedImageUrl.protocol!=="http:" && parsedImageUrl.protocol!=="https:") throw new Error();
      }catch(error){
        toast("La imagen debe tener una URL válida que empiece por http:// o https://.");
        return;
      }
    }
    var colors=["#0e7c5b","#e8502f","#0e86a8","#c2255c","#d99a16"];
    var nd={id:"plato-"+Date.now(), name:name, desc:"Recién añadido a la carta de "+RESTAURANT.name,
            price:Math.round(price*2)/2, cat:cat, tag:"Nuevo",
            color:colors[MENU.length%colors.length], icon:"circle",imageUrl:imageUrl||null};
    MENU.push(nd); dishById[nd.id]=nd;
    addLog("Nuevo plato en la carta: <b>"+esc(name)+"</b> ("+eur(nd.price)+")","green");
    render();
    toast("«"+name+"» ya está en la carta del cliente.");
    saveDemoAction({
      action:"add_menu_item",itemId:nd.id,name:nd.name,description:nd.desc,
      category:nd.cat,price:nd.price,tag:nd.tag,color:nd.color,icon:nd.icon,imageUrl:nd.imageUrl
    });
  }
  else if(a==="perm"){
    var person=S.staff[parseInt(el.getAttribute("data-idx"),10)];
    var perm=el.getAttribute("data-perm");
    if(!person || person.locked || !person.id) return;
    var previousPermission=!!person.perms[perm];
    person.perms[perm]=!person.perms[perm];
    var permLabel=PERMS.filter(function(p){return p.id===perm;})[0].label;
    addLog("Permiso «"+permLabel+"» de <b>"+esc(person.name)+"</b>: "+(person.perms[perm]?"activado":"desactivado"), person.perms[perm]?"green":"red");
    render();
    toast(person.name+": «"+permLabel+"» "+(person.perms[perm]?"activado.":"desactivado. Mira su pantalla de Camarero." ));
    saveDemoAction({
      action:"set_staff_permission",staffId:person.id,permission:perm,allowed:person.perms[perm]
    }).then(function(result){
      if(!result){
        person.perms[perm]=previousPermission;
        render();
      }
    });
  }
  else if(a==="add-staff"){
    var sname=document.getElementById("newStaffName").value.trim();
    var srole=document.getElementById("newStaffRole").value;
    if(!sname){ toast("Escribe el nombre de la persona para añadirla al equipo."); return; }
    var scolors=["#0e86a8","#e8502f","#c2255c","#0e7c5b","#d99a16"];
    var newStaff={name:sname, role:srole, zone:"Por asignar",
                  color:scolors[S.staff.length%scolors.length],
                  perms:{pedidos:true, cobrar:false, carta:false}};
    S.staff.push(newStaff);
    addLog("<b>"+esc(sname)+"</b> se une al equipo como "+esc(srole.toLowerCase()),"green");
    render();
    toast(sname+" ya forma parte del equipo de "+RESTAURANT.name+".");
    saveDemoAction({
      action:"add_staff",name:sname,role:srole,zone:"Por asignar",
      color:scolors[(S.staff.length-1)%scolors.length]
    }).then(function(result){
      if(result && result.staffId){
        newStaff.id=result.staffId;
        newStaff.accessCode=result.accessCode||"";
        render();
      }
    });
  }
});

document.addEventListener("error",function(event){
  if(event.target.classList.contains("thumb-image"))event.target.hidden=true;
},true);

/* reloj y tiempos de espera */
setInterval(function(){
  document.getElementById("chromeClock").textContent=clock(Date.now());
  document.querySelectorAll("[data-wait]").forEach(function(el){
    var span=el.querySelector("span:last-child");
    if(span) span.textContent=elapsed(parseInt(el.getAttribute("data-wait"),10));
  });
},20000);

loadRestaurantData();
