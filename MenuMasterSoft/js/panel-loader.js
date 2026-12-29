"use strict";

var params=new URLSearchParams(window.location.search);
var restaurantId=(params.get("restaurantId")||"kosta").toLowerCase();
var panelName=document.body.getAttribute("data-panel");
var frame=document.getElementById("panelFrame");
frame.src="../index.html?panel="+encodeURIComponent(panelName)+"&restaurantId="+encodeURIComponent(restaurantId);

fetch("data/restaurants.json").then(function(response){
  if(!response.ok) throw new Error("No se pudo cargar data/restaurants.json");
  return response.json();
}).then(function(data){
  var restaurant=data.restaurants[restaurantId];
  if(!restaurant) throw new Error("No existe el restaurante "+restaurantId);
  document.title=restaurant.name+" · Panel de "+(panelName==="admin"?"administrador":panelName);
  frame.title="Panel de "+(panelName==="admin"?"administrador":panelName)+" de "+restaurant.name;
}).catch(function(error){
  document.title="Restaurante no encontrado";
  frame.remove();
  var message=document.createElement("p");
  message.className="empty";
  message.textContent=error.message;
  document.body.appendChild(message);
});