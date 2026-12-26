/* ENLACE DIGITAL main delivery-data adapter; staging is disabled. */
(function(){
'use strict';
const O='ed_delivery_origins_demo_v1',S='ed_delivery_suppliers_demo_v1',A='ed_product_origins_demo_v1',U='https://ubrvuplslconfxwpfzxj.supabase.co';
let busy=false;
const read=(k,d)=>{try{return JSON.parse(localStorage.getItem(k)||JSON.stringify(d))}catch(e){return d}};
function status(m,err=false){const x=document.getElementById('ed-sync-status');if(x){x.textContent=m;x.style.display='block';x.style.color=err?'#b42318':'#147d59'}else if(err)alert(m)}
async function headers(){if(typeof edToken!=='function')throw Error('Inicia sesión como administrador');return {apikey:ED_KEY,Authorization:'Bearer '+await edToken(),'Content-Type':'application/json',Prefer:'resolution=merge-duplicates,return=minimal'}}
async function api(path,opts={}){const h=await headers(),r=await fetch(U+'/rest/v1/'+path,{...opts,headers:{...h,...opts.headers}});if(!r.ok){let e='Error HTTP '+r.status;try{e=(await r.json()).message||e}catch(x){}throw Error(e)}return r.status===204?null:r.json()}
async function load(){
 if(busy)return false;busy=true;
 try{
  const [ss,ww,ll]=await Promise.all([api('ed_delivery_suppliers?select=*'),api('ed_delivery_warehouses?select=*'),api('ed_product_warehouses?select=product_id,warehouse_id')]);
  if(!Array.isArray(ss)||!Array.isArray(ww)||!Array.isArray(ll))throw Error('Respuesta incompleta de la base principal');
  localStorage.setItem(S,JSON.stringify(ss.map(x=>({id:x.id,name:x.name,active:x.active!==false}))));
  localStorage.setItem(O,JSON.stringify(ww.map(x=>({id:x.id,warehouseNumber:Number(x.warehouse_number)||null,name:x.name,type:x.type,supplierId:x.supplier_id,municipality:x.municipality,address:x.address,lat:x.latitude,lng:x.longitude,active:x.active!==false,defaultForSupplier:x.default_for_supplier===true}))));
  const assoc={};ll.forEach(x=>(assoc[String(x.product_id)]??=[]).push(x.warehouse_id));localStorage.setItem(A,JSON.stringify(assoc));return true;
 }catch(e){status('No se pudo cargar entregas desde la base principal: '+e.message,true);return false}finally{busy=false}
}
async function saveEntities(){const ss=read(S,[]).map(x=>({id:x.id,name:x.name,active:x.active!==false})),ww=read(O,[]).map(x=>({id:x.id,supplier_id:x.supplierId||null,name:x.name,type:x.type,municipality:x.municipality,address:x.address,latitude:x.lat??null,longitude:x.lng??null,active:x.active!==false,default_for_supplier:x.defaultForSupplier===true}));if(ss.length)await api('ed_delivery_suppliers?on_conflict=id',{method:'POST',body:JSON.stringify(ss)});if(ww.length)await api('ed_delivery_warehouses?on_conflict=id',{method:'POST',body:JSON.stringify(ww)});}
async function saveAssociations(){const m=read(A,{});for(const [id,ids] of Object.entries(m)){const n=Number(id);if(!Number.isSafeInteger(n)||n<1||!Array.isArray(ids))continue;await api('ed_product_warehouses?product_id=eq.'+n,{method:'DELETE'});if(ids.length)await api('ed_product_warehouses?on_conflict=product_id,warehouse_id',{method:'POST',body:JSON.stringify(ids.map(warehouse_id=>({product_id:n,warehouse_id})))});}}
function wrap(n,fn){const old=window[n];if(typeof old==='function')window[n]=function(...a){return fn(old,a)}}
function init(){
 wrap('edDeliverySuppliersRead',()=>read(S,[]));
 wrap('edDeliveryOriginsRead',()=>read(O,[]));
 wrap('edProductOriginsRead',()=>read(A,{}));
 wrap('edDeliveryPersistAndInvalidate',(old,a)=>{const ok=old.apply(window,a);if(ok&&(a[0]===S||a[0]===O))saveEntities().then(async()=>{await load();status('Guardado en la base principal. La numeración está sincronizada.')}).catch(e=>status('No se confirmó el guardado principal: '+e.message,true));return ok});
 wrap('edProductOriginsSave',(old,a)=>{const ok=old.apply(window,a);if(ok)saveAssociations().then(()=>status('Asociación guardada en la base principal.')).catch(e=>status('No se confirmó la asociación: '+e.message,true));return ok});
 const oldTab=window.adminTab;if(typeof oldTab==='function')window.adminTab=function(tab){if(tab==='delivery'||tab==='inventory'){load().then(ok=>{if(ok)oldTab.call(window,tab)});return}return oldTab.apply(this,arguments)};
 const oldLogin=window.edLogin;if(typeof oldLogin==='function')window.edLogin=async function(){const r=await oldLogin.apply(this,arguments);if(edAdminAuthorized)await load();return r};
 if(edAdminAuthorized)load();
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();