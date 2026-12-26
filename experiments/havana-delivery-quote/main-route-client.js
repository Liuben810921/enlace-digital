/* Buyer checkout route client; production Supabase main, test-phase checkout only. */
(function(root){
 'use strict';
 const endpoint='https://ubrvuplslconfxwpfzxj.supabase.co/functions/v1/ed-geoapify-routing';
 const publishableKey='sb_publishable_HofeIvey6J9qHynCjYNUQw_A6sfXTR5';
 async function warehouses(token){
  if(typeof token!=='string'||!/^[a-f0-9]{64}$/i.test(token))throw Error('Inicia sesión como gestor.');
  let response,body;
  try{
   response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json',apikey:publishableKey,Authorization:'Bearer '+token},body:JSON.stringify({purpose:'manager-warehouses'}),cache:'no-store',credentials:'omit'});
   body=await response.json();
  }catch{throw Error('No se pudieron cargar los almacenes.')}
  if(!response.ok||!Array.isArray(body.warehouses)||body.warehouses.some(w=>!Number.isSafeInteger(w.number)||w.number<1))throw Error('No se pudieron cargar los almacenes. Revisa tu sesión.');
  return body.warehouses;
 }
 async function calculate({token,destination,productIds,purpose,warehouseNumber}={}){
  if(typeof token!=='string'||!/^[a-f0-9]{64}$/i.test(token))throw Error('Sesión del cliente de prueba inválida.');
  if(!destination||destination.province!=='La Habana'||typeof destination.municipality!=='string'||typeof destination.address!=='string')throw Error('Dirección de prueba incompleta.');
  if(!(purpose==='manager-quote'&&productIds===undefined)&&(!Array.isArray(productIds)||!productIds.length||productIds.length>20||productIds.some(id=>typeof id!=='string'||!id.length)||new Set(productIds).size!==productIds.length))throw Error('Productos de prueba inválidos.');
  const retry='El mapa no respondió. Pulsa «Calcular distancia de entrega» para volver a intentarlo.';
  const refine='No pudimos ubicar esa dirección en el municipio elegido. Revisa la calle, el número y las entrecalles. El GPS es opcional.';
  let response,body;
  try{
   response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json',apikey:publishableKey,Authorization:'Bearer '+token},body:JSON.stringify({destination,productIds,...(purpose==='manager-quote'?{purpose,...(warehouseNumber!==undefined?{warehouseNumber}:{})}: {})}),cache:'no-store',credentials:'omit'});
   body=await response.json();
  }catch{throw Error(retry)}
  const messages={
   CUSTOMER_SESSION_INVALID:'Tu sesión venció. Vuelve a iniciar sesión para calcular la entrega.',
   MANAGER_SESSION_INVALID:'Tu sesión de gestor venció. Vuelve a iniciar sesión.',MANAGER_QUOTE_RATE_LIMIT:'Demasiadas consultas. Espera un minuto antes de volver a calcular.',
   DESTINATION_AMBIGUOUS:refine,DESTINATION_NOT_FOUND:refine,DESTINATION_NOT_CONFIRMED_IN_HAVANA:refine,
   INVALID_DELIVERY_CONTEXT:'Revisa la dirección de entrega y el municipio seleccionado.',
   MAIN_WAREHOUSE_NOT_VERIFIED:'El almacén principal no tiene una ubicación verificada. Consulta a Administración.',
   PRODUCT_ORIGIN_NOT_VERIFIED:'Falta confirmar el almacén de un producto del carrito. Contacta con la tienda.',
   MAIN_DAILY_ROUTE_BUDGET_EXHAUSTED:'Hoy se alcanzó el límite de consultas al mapa. Contacta con la tienda para confirmar la entrega.',
   ROAD_ROUTE_NOT_AVAILABLE:'No encontramos una ruta por carretera. Revisa la ubicación de entrega.',
   GEOCODING_UNAVAILABLE:retry,GEOCODING_PROVIDER_ERROR:retry,ROUTING_UNAVAILABLE:retry,ROUTING_PROVIDER_ERROR:retry
  };
  if(!response.ok||body?.status==='PENDIENTE'){
   throw Error(messages[body?.reason]||'No pudimos calcular la entrega. Vuelve a intentarlo en unos minutos.');
  }
  const allowedRouteStatus=body?.status==='RUTAS_VIALES_APROXIMADAS'?'approximate':'verified';if(!['RUTAS_VIALES_REALES','RUTAS_VIALES_APROXIMADAS'].includes(body?.status)||!Array.isArray(body.routes)||!body.routes.length||!body.destination||!Number.isFinite(body.destination.lat)||!Number.isFinite(body.destination.lon)||body.routes.some(r=>r?.status!==allowedRouteStatus||typeof r.originId!=='string'||!Number.isFinite(r.km)||r.km<0||!Number.isFinite(r.durationSeconds)))throw Error('No pudimos verificar la distancia. Vuelve a intentarlo.');
  return body;
 }
 if(root)root.EDMainRouteClient=Object.freeze({calculate,warehouses});
 if(typeof module==='object'&&module.exports)module.exports={calculate,warehouses,endpoint};
})(typeof window!=='undefined'?window:globalThis);
