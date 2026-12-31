"use strict";

var clientRestaurant=null;
var clientMenu=[];
var clientCategories=[];
var clientTableId=5;
var clientSessionToken="";
var clientAuthorized=false;
var clientAccessError="";
var clientRequestedTableId=null;
var clientCart={};
var clientCategory="Todo";
var clientNote="";
var clientPayChoice="ahora";
var clientPayMethod="tarjeta";
var clientSheetOpen=false;
var clientOrder=null;
var clientSyncTimer=null;
var clientSyncing=false;
var clientWriteInFlight=false;
var clientLastLocalWriteAt=0;
var clientLastSnapshot="";

function clientEscape(value){
  return String(value).replace(/[&<>"']/g,function(char){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char];});
}
function clientEur(value){return value.toLocaleString("es-ES",{style:"currency",currency:clientRestaurant?clientRestaurant.currency:"EUR"});}
function clientCount(){return Object.keys(clientCart).reduce(function(sum,id){return sum+clientCart[id];},0);}
function clientTotal(){return Object.keys(clientCart).reduce(function(sum,id){return sum+clientMenu.find(function(dish){return dish.id===id;}).price*clientCart[id];},0);}

function renderClientCategories(){
  document.getElementById("clientCategories").innerHTML=clientCategories.map(function(category){
    return '<button class="client-category" type="button" role="tab" aria-selected="'+(clientCategory===category)+'" data-client-action="category" data-client-category="'+clientEscape(category)+'">'+clientEscape(category)+'</button>';
  }).join("");
}

function renderClientMenu(){
  var dishes=clientMenu.filter(function(dish){return clientCategory==="Todo"||dish.cat===clientCategory;});
  document.getElementById("clientMenu").innerHTML=dishes.map(function(dish){
    var quantity=clientCart[dish.id]||0;
    var image='<span class="client-dish-mark" style="background:'+dish.color+'" aria-hidden="true">'+clientEscape(dish.name.slice(0,1))
      +(dish.imageUrl?'<img class="client-dish-image" src="'+clientEscape(dish.imageUrl)+'" alt="">':"")+'</span>';
    return '<article class="client-dish">'+image
      +'<div class="client-dish-copy"><h3 class="client-dish-title">'+clientEscape(dish.name)+(dish.tag?'<span class="client-dish-tag">'+clientEscape(dish.tag)+'</span>':"")+'</h3>'
      +'<p class="client-dish-desc">'+clientEscape(dish.desc)+'</p><span class="client-dish-price">'+clientEur(dish.price)+'</span></div>'
      +(quantity?'<div class="client-quantity"><button type="button" data-client-action="subtract" data-client-id="'+dish.id+'" aria-label="Quitar uno de '+clientEscape(dish.name)+'">-</button><span>'+quantity+'</span><button type="button" data-client-action="add" data-client-id="'+dish.id+'" aria-label="Añadir otro de '+clientEscape(dish.name)+'">+</button></div>'
      :'<button class="client-quantity client-add" type="button" data-client-action="add" data-client-id="'+dish.id+'" aria-label="Añadir '+clientEscape(dish.name)+'"><span aria-hidden="true">+</span></button>')
      +'</article>';
  }).join("");
}

document.getElementById("clientMenu").addEventListener("error",function(event){
  if(event.target.classList.contains("client-dish-image"))event.target.hidden=true;
},true);

function renderClientCartBar(){
  var root=document.getElementById("clientCartBar");
  root.innerHTML=clientCount()?'<div class="client-cartbar"><button class="btn client-cart-button" type="button" data-client-action="open-cart"><span>Ver pedido · '+clientCount()+(clientCount()===1?" plato":" platos")+'</span><span class="mono">'+clientEur(clientTotal())+'</span></button></div>':"";
}

function renderClientSheet(){
  var root=document.getElementById("clientSheetRoot");
  if(!clientSheetOpen){root.innerHTML="";return;}
  var lines=Object.keys(clientCart).map(function(id){
    var dish=clientMenu.find(function(item){return item.id===id;});
    return '<div class="client-cart-line"><span>'+clientCart[id]+' x '+clientEscape(dish.name)+'</span><b>'+clientEur(dish.price*clientCart[id])+'</b></div>';
  }).join("");
  var content='<h2 id="clientCartTitle">Tu pedido</h2><p class="client-sheet-lead">Se enviará directamente a cocina para la mesa '+clientTableId+'.</p>'+lines
    +'<label class="client-note-label" for="clientNote">Nota para cocina (opcional)</label><input class="client-note" id="clientNote" maxlength="90" value="'+clientEscape(clientNote)+'" placeholder="Sin picante, por favor...">'
    +'<p class="client-pay-heading">¿Cuándo quieres pagar?</p><div class="client-pay-options">'
    +'<button class="client-pay-option" type="button" data-client-action="pay-choice" data-client-choice="ahora" aria-pressed="'+(clientPayChoice==="ahora")+'">Pagar ahora<small>Pago de demostración al enviar.</small></button>'
    +'<button class="client-pay-option" type="button" data-client-action="pay-choice" data-client-choice="final" aria-pressed="'+(clientPayChoice==="final")+'">Pagar al final<small>Pide la cuenta cuando termines.</small></button></div>'
    +(clientPayChoice==="ahora"?'<div class="client-methods"><button class="client-method" type="button" data-client-action="pay-method" data-client-method="tarjeta" aria-pressed="'+(clientPayMethod==="tarjeta")+'">Tarjeta</button><button class="client-method" type="button" data-client-action="pay-method" data-client-method="bizum" aria-pressed="'+(clientPayMethod==="bizum")+'">Bizum</button></div>':"")
    +'<div class="client-total"><span>Total</span><strong>'+clientEur(clientTotal())+'</strong></div>'
    +'<button class="btn client-submit" type="button" data-client-action="send-order">Enviar pedido a cocina</button>'
    +'<button class="btn btn-line client-cancel" type="button" data-client-action="close-cart">Seguir mirando la carta</button>'
    +'<p class="client-demo-note">No se realiza ningún cobro real.</p>';
  var currentSheet=root.querySelector(".client-sheet");
  if(currentSheet){
    if(!clientHasActiveEditor() && currentSheet.innerHTML!==content) currentSheet.innerHTML=content;
    return;
  }
  root.innerHTML='<div class="client-drawer" data-client-action="close-bg"><section class="client-sheet" role="dialog" aria-modal="true" aria-labelledby="clientCartTitle">'+content+'</section></div>';
}

function renderClientOrder(){
  var status=document.getElementById("clientOrderStatus");
  if(!clientOrder){status.hidden=true;status.innerHTML="";return;}
  var statusLabels={
    nuevo:"recibido por cocina",
    preparando:"en preparación",
    listo:"listo para entregar",
    entregado:"entregado"
  };
  status.hidden=false;
  status.innerHTML='<strong>Pedido '+clientEscape(clientOrder.id)+': '+clientEscape(statusLabels[clientOrder.status]||"enviado a cocina")+'.</strong> Total: '+clientEur(clientOrder.total)+(clientOrder.paid?" · pago registrado":clientOrder.payChoice==="ahora"?" · pago de demostración registrado":" · pagarás al final");
}

function renderClientAccess(){
  var access=document.getElementById("clientAccess");
  var error=document.getElementById("clientAccessError");
  access.hidden=clientAuthorized;
  error.hidden=!clientAccessError;
  error.textContent=clientAccessError;
}

function renderClient(){
  renderClientAccess();
  renderClientCategories();
  renderClientMenu();
  renderClientCartBar();
  renderClientSheet();
  renderClientOrder();
}

var clientToastTimer;
function showClientToast(message){
  var toast=document.getElementById("clientToast");
  toast.textContent=message;
  toast.classList.add("show");
  clearTimeout(clientToastTimer);
  clientToastTimer=setTimeout(function(){toast.classList.remove("show");},3200);
}

function isClientFullscreen(){
  return document.body.classList.contains("client-fullscreen-fallback")
    || document.fullscreenElement===document.body;
}

function updateClientFullscreenButton(){
  var button=document.getElementById("clientFullscreenButton");
  if(!button)return;
  var active=isClientFullscreen();
  var label=active?"Salir de pantalla completa":"Ampliar a pantalla completa";
  button.setAttribute("aria-label",label);
  button.setAttribute("aria-pressed",String(active));
  button.title=label;
  button.innerHTML=active
    ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3v3a2 2 0 0 1-2 2H3M16 3v3a2 2 0 0 0 2 2h3M21 16h-3a2 2 0 0 0-2 2v3M3 16h3a2 2 0 0 1 2 2v3"/></svg>'
    : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>';
}

function enterClientFullscreenFallback(error){
  document.body.classList.add("client-fullscreen-fallback");
  updateClientFullscreenButton();
  showClientToast("El navegador no permite pantalla completa nativa; se amplió la carta.");
  if(error) console.error("No se pudo activar pantalla completa nativa.",error);
}

function toggleClientFullscreen(){
  if(document.body.classList.contains("client-fullscreen-fallback")){
    document.body.classList.remove("client-fullscreen-fallback");
    updateClientFullscreenButton();
    return;
  }
  var page=document.body;
  if(document.fullscreenElement===page){
    document.exitFullscreen().catch(function(error){
      showClientToast("No se pudo salir de pantalla completa.");
      console.error(error);
    });
    return;
  }
  if(!page || typeof page.requestFullscreen!=="function"){
    enterClientFullscreenFallback();
    return;
  }
  try{
    page.requestFullscreen().catch(enterClientFullscreenFallback);
  }catch(error){
    enterClientFullscreenFallback(error);
  }
}

document.getElementById("clientFullscreenButton").addEventListener("click",toggleClientFullscreen);
document.addEventListener("fullscreenchange",updateClientFullscreenButton);

function clientHasActiveEditor(){
  var active=document.activeElement;
  return active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName);
}

function clientSessionStorageKey(){
  return "menumaster:"+clientRestaurant.id+":table:"+clientTableId;
}

function clearClientSession(message){
  if(clientRestaurant) sessionStorage.removeItem(clientSessionStorageKey());
  clientSessionToken="";
  clientAuthorized=false;
  clientOrder=null;
  clientAccessError=message||"Esta sesión ya no está activa. Pide un PIN nuevo al camarero.";
  renderClientAccess();
  renderClientOrder();
}

function requestClientSessionStatus(){
  if(!clientRestaurant || !clientSessionToken) return Promise.resolve(null);
  return fetch(clientSessionApiUrl,{
    method:"POST",
    headers:{"Content-Type":"application/json"},
    body:JSON.stringify({
      action:"status",restaurantId:clientRestaurant.id,
      tableNumber:clientTableId,accessToken:clientSessionToken
    })
  }).then(function(response){
    return response.json().then(function(data){
      if(response.status===401 || data.active===false){
        clearClientSession("La sesión de esta mesa terminó. Pide un PIN nuevo al camarero.");
        return null;
      }
      if(!response.ok) throw new Error(data.error||"No se pudo consultar el pedido.");
      clientAuthorized=true;
      clientAccessError="";
      clientOrder=data.order?{
        id:data.order.id,total:data.order.total,payChoice:data.order.paymentTiming,
        status:data.order.status,paid:!!data.order.paid
      }:null;
      renderClient();
      return data;
    });
  });
}

function verifyClientPin(pin){
  if(!clientRestaurant) return;
  var submit=document.querySelector("#clientAccessForm button[type=submit]");
  submit.disabled=true;
  fetch(clientSessionApiUrl,{
    method:"POST",
    headers:{"Content-Type":"application/json"},
    body:JSON.stringify({
      action:"verify",restaurantId:clientRestaurant.id,
      tableNumber:clientTableId,pin:pin
    })
  }).then(function(response){
    return response.json().then(function(data){
      if(!response.ok) throw new Error(data.error||"No se pudo validar el PIN.");
      return data;
    });
  }).then(function(data){
    clientSessionToken=data.accessToken;
    sessionStorage.setItem(clientSessionStorageKey(),clientSessionToken);
    clientAuthorized=true;
    clientAccessError="";
    document.getElementById("clientAccessPin").value="";
    return requestClientSessionStatus();
  }).catch(function(error){
    clientAccessError=error.message;
    renderClientAccess();
    console.error(error);
  }).finally(function(){
    submit.disabled=false;
  });
}

function applyClientSnapshot(data,restaurantId){
  var updated=data.restaurants && data.restaurants[restaurantId];
  if(!updated) throw new Error("La respuesta del servidor no incluye este restaurante.");

  var snapshot=JSON.stringify(updated);
  if(snapshot===clientLastSnapshot || clientHasActiveEditor()) return;
  clientLastSnapshot=snapshot;
  if(clientSheetOpen){
    var noteInput=document.getElementById("clientNote");
    if(noteInput) clientNote=noteInput.value;
  }

  clientRestaurant=updated;
  clientMenu=updated.menu.filter(function(dish){return dish.available;});
  clientCategories=updated.categories;
  clientTableId=clientRequestedTableId||updated.defaultTableId;
  Object.keys(clientCart).forEach(function(id){
    if(!clientMenu.some(function(dish){return dish.id===id;})) delete clientCart[id];
  });
  if(clientCategories.indexOf(clientCategory)===-1) clientCategory="Todo";

  document.title=clientRestaurant.name+" · Carta y pedidos";
  document.getElementById("restaurantName").textContent=clientRestaurant.name;
  document.getElementById("clientRestaurantLabel").textContent="Restaurante "+clientRestaurant.name;
  document.getElementById("clientCuisine").textContent=clientRestaurant.cuisine;
  document.getElementById("clientTagline").textContent=clientRestaurant.tagline;
  document.getElementById("clientTableId").textContent=clientTableId;
  document.getElementById("clientQrNote").textContent="Mesa "+clientTableId+". Pide el PIN temporal al camarero para enviar pedidos desde esta carta.";
  document.getElementById("clientOpenHours").textContent=clientRestaurant.openingHours;
  var hero=document.getElementById("clientHeroImage");
  hero.hidden=!clientRestaurant.heroImage;
  hero.src=clientRestaurant.heroImage||"";
  hero.alt="Plato de "+clientRestaurant.cuisine+" servido en "+clientRestaurant.name;
  hero.parentElement.style.background=clientRestaurant.heroColor;
  ["clientHomeLink","clientBackLink"].forEach(function(linkId){
    document.getElementById(linkId).href="../index.html?restaurantId="+encodeURIComponent(clientRestaurant.id)+"#demo";
  });
  renderClient();
}

function syncClientData(){
  if(!clientRestaurant || clientSyncing || clientWriteInFlight || document.hidden
    || Date.now()-clientLastLocalWriteAt<2000 || clientHasActiveEditor()) return;
  clientSyncing=true;
  var requests=[fetch(clientRestaurantDataUrl,{cache:"no-store"}).then(function(response){
    if(!response.ok) throw new Error("No se pudieron sincronizar los datos del restaurante.");
    return response.json();
  }).then(function(data){applyClientSnapshot(data,clientRestaurant.id);})];
  if(clientSessionToken) requests.push(requestClientSessionStatus());
  Promise.all(requests).catch(function(error){
    console.error("Error al sincronizar la carta y el pedido:",error);
  }).finally(function(){
    clientSyncing=false;
  });
}

function startClientSync(){
  if(clientSyncTimer!==null) return;
  clientSyncTimer=window.setInterval(syncClientData,3000);
  document.addEventListener("visibilitychange",function(){
    if(!document.hidden) syncClientData();
  });
}

document.addEventListener("input",function(event){
  if(event.target.id==="clientNote") clientNote=event.target.value;
});

document.getElementById("clientAccessForm").addEventListener("submit",function(event){
  event.preventDefault();
  verifyClientPin(document.getElementById("clientAccessPin").value.trim());
});

document.addEventListener("click",function(event){
  var control=event.target.closest("[data-client-action]");
  if(!control)return;
  var action=control.getAttribute("data-client-action");
  if(action==="category") clientCategory=control.getAttribute("data-client-category");
  else if(action==="add"){
    var addId=control.getAttribute("data-client-id");
    clientCart[addId]=(clientCart[addId]||0)+1;
  } else if(action==="subtract"){
    var subtractId=control.getAttribute("data-client-id");
    clientCart[subtractId]-=1;
    if(clientCart[subtractId]<=0)delete clientCart[subtractId];
  } else if(action==="open-cart") clientSheetOpen=true;
  else if(action==="close-cart") clientSheetOpen=false;
  else if(action==="close-bg"){
    if(event.target===control)clientSheetOpen=false;
    else return;
  } else if(action==="pay-choice") clientPayChoice=control.getAttribute("data-client-choice");
  else if(action==="pay-method") clientPayMethod=control.getAttribute("data-client-method");
  else if(action==="send-order"){
    if(!clientCount())return;
    if(!clientAuthorized || !clientSessionToken){
      clientAccessError="Valida primero el PIN temporal de esta mesa.";
      clientSheetOpen=false;
      renderClient();
      showClientToast("Valida el PIN de esta mesa antes de enviar el pedido a cocina.");
      document.getElementById("clientAccess").scrollIntoView({behavior:"smooth",block:"center"});
      return;
    }
    control.disabled=true;
    control.textContent="Enviando pedido...";
    clientWriteInFlight=true;
    clientLastLocalWriteAt=Date.now();
    fetch(clientOrdersUrl,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({
      restaurantId:clientRestaurant.id,
      tableNumber:clientTableId,
      tableToken:clientSessionToken,
      items:Object.keys(clientCart).map(function(id){return {id:id,qty:clientCart[id]};}),
      note:clientNote,
      paymentTiming:clientPayChoice,
      paymentMethod:clientPayMethod
    })}).then(function(response){
      return response.json().then(function(data){
        if(!response.ok){
          var error=new Error(data.error||"No se pudo enviar el pedido.");
          error.status=response.status;
          throw error;
        }
        return data;
      });
    }).then(function(data){
      clientLastLocalWriteAt=Date.now();
      clientOrder={
        id:data.order.id,total:data.order.total,payChoice:data.order.paymentTiming,
        status:data.order.status,paid:data.order.paymentStatus==="pagado"
      };
      clientCart={};
      clientNote="";
      clientSheetOpen=false;
      renderClient();
      showClientToast("Pedido enviado a cocina para la mesa "+clientTableId+".");
    }).catch(function(error){
      if(error.status===403) clearClientSession(error.message);
      renderClient();
      showClientToast(error.message);
      console.error(error);
    }).finally(function(){
      clientWriteInFlight=false;
    });
    return;
  }
  renderClient();
});

var clientRestaurantDataUrl=new URL("../../api/restaurants.php",document.currentScript.src).href;
var clientOrdersUrl=new URL("../../api/orders.php",document.currentScript.src).href;
var clientSessionApiUrl=new URL("../../api/table-session.php",document.currentScript.src).href;
var requestedRestaurantId=(new URLSearchParams(window.location.search).get("restaurantId")||"").toLowerCase();
var requestedTableValue=new URLSearchParams(window.location.search).get("tableNumber");
fetch(clientRestaurantDataUrl,{cache:"no-store"}).then(function(response){
  if(!response.ok) throw new Error("No se pudieron cargar los datos de restaurantes desde el servidor.");
  return response.json();
}).then(function(data){
  var id=requestedRestaurantId||data.defaultRestaurantId;
  if(requestedTableValue!==null){
    clientRequestedTableId=Number(requestedTableValue);
    if(!Number.isInteger(clientRequestedTableId)||clientRequestedTableId<1
      ||!data.restaurants[id]||clientRequestedTableId>data.restaurants[id].tableCount){
      throw new Error("El número de mesa del QR no es válido.");
    }
  }
  applyClientSnapshot(data,id);
  clientSessionToken=sessionStorage.getItem(clientSessionStorageKey())||"";
  if(clientSessionToken) requestClientSessionStatus().catch(function(error){
    console.error("No se pudo validar la sesión de esta mesa:",error);
  });
  startClientSync();
}).catch(function(error){
  var root=document.getElementById("clientMenu");
  root.innerHTML='<div class="empty"><b>No se pudo abrir este restaurante</b>'+clientEscape(error.message)+'</div>';
  console.error(error);
});