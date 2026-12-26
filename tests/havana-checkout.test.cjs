'use strict';
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),test=require('node:test');
const html=fs.readFileSync('index.html','utf8');
const part=(a,b)=>{const i=html.indexOf(a),j=html.indexOf(b,i+1);assert(i>=0&&j>i,a);return html.slice(i,j)};
const src=[
  part('function edDeliveryAddressDisplay(','function edOfficialDirectToggle('),
  part('const ED_CUBA_MUNICIPIOS=','function edOfficialRecipientEdit('),
  part('function edDeliveryPreparationGroups(','const ED_CHECKOUT_PREPARATION_DRAFT_KEY'),
  part('function edDeliveryPreparationConfirm(','function edOfficialRecipientSelect(')
].join('\n');
const route=(id,km,productIds)=>({originId:id,originName:'Almacén '+id,km,billableKm:Math.max(3,Math.round(km)),durationSeconds:840,status:'approximate',productIds});
const base={nombre:'Prueba',telefono:'00000000',residencia:'cuba',numero:1,provincia:'La Habana',municipio:'Plaza de la Revolución',barrio:'Vedado',direccion_habitual:'Calle 23 y L'};
function shop({routes=[route('w1',8.78,['5'])],products=[{id:5}],lines,tariff}={}){
  const state={products:products.map(p=>({name:'Equipo',qty:5,price:100,disponible:true,...p})),deliveryTariff:tariff||{normalCupPerKm:200}};
  const elements=new Map(),requests=[],alerts=[],orders=[];
  const el=id=>{if(!elements.has(id))elements.set(id,{tagName:id.endsWith('Neighborhood')?'SELECT':'DIV',value:'',dataset:{},hidden:false,innerHTML:'',textContent:'',style:{},isConnected:true,replaceChildren(...children){this.children=children},append(child){this.children.push(child)}});return elements.get(id)};
  let rendered='';
  const ctx={state,cart:lines||products.map(p=>({id:p.id,qty:1})),ED_CUSTOMER_MAIN_ROUTING_ENABLED:true,ED_CUSTOMER_STAGING_MODE:false,
    edInventoryLoaded:true,edInventoryPendingSaves:0,edInventorySnapshot:JSON.stringify(state.products),edDeliveryContextRevision:()=>0,
    edDeliveryIsQuarantined:()=>false,ED_PRODUCT_ORIGINS_KEY:'links',ED_DELIVERY_ORIGINS_KEY:'origins',ED_DELIVERY_SUPPLIERS_KEY:'suppliers',ED_DELIVERY_DESTINATIONS_KEY:'destinations',
    localStorage:{getItem:key=>key==='enlace_demo_v1'?JSON.stringify(state):null},
    sessionStorage:{getItem:()=>null,setItem:()=>{},removeItem:()=>{}},crypto,
    document:{getElementById:el,createElement:()=>({style:{}})},esc:String,money:String,
    edCustomerProfile:{...base},edCustomerSession:{token:'test'},edCustomerToken:async()=>'test',
    edCustomerRecipients:[{...base,id:1,nombre:'Otra persona',direccion:'Calle 12 y 23'}],
    edCustomerDeliveryLocations:[{id:8,provincia:'La Habana',municipio:'Playa',barrio:'La Ceiba',direccion:'58B entre 45 y 47'}],
    validateCart:()=>({removed:0,adjusted:0}),modal:s=>{rendered=s},alert:s=>alerts.push(s),
    edDeliveryOriginsRead:()=>[],edCustomerRequest:async(action,payload)=>{
      assert.equal(action,'order-test-create');orders.push(payload.order);
      return {order:{id:1,code:'TEST'}};
    },demoOrders:()=>[],saveDemoOrders:()=>{},edPersistCart:()=>{},renderShop:()=>{},renderFloatingCart:()=>{},
    window:{EDOfflineQuote:require('../experiments/havana-delivery-quote/quote.js'),EDMainRouteClient:{calculate:async args=>{
      requests.push(args);return {status:'RUTAS_VIALES_APROXIMADAS',routes,destination:{precision:'street'}};
    }}}};
  vm.createContext(ctx);vm.runInContext(src,ctx);
  return {ctx,orders,requests,alerts,el,rendered:()=>rendered,quote:()=>vm.runInContext('edSimulatedCheckoutReview?.deliveryQuote',ctx),
    async start(choice='self',coords=null){await ctx.edOfficialOrderPreview(choice,coords);return ctx.edMainRouteCheckoutCalculate()},
    async confirm(){await ctx.edDeliveryPreparationConfirm();await new Promise(setImmediate)}};
}
test('clean customer browser can confirm with the server warehouse, no admin storage',async()=>{
  const s=shop();
  assert.equal(await s.start(),true);assert.equal(s.quote().customerShippingCUP,1800);
  await s.confirm();
  assert.equal(s.orders.length,1,s.alerts.join('; '));
  assert.equal(s.orders[0].items[0].originId,'w1');
  assert.equal(s.orders[0].items[0].originName,'Almacén w1');
  assert.equal(s.orders[0].approximateKm,9);
  assert.equal(s.orders[0].customerShippingCUP,1800);
  assert.match(s.rendered(),/Pedido de prueba guardado/);
});
test('each product and color gets its own eligible warehouse, shipping uses the farthest',async()=>{
  const s=shop({products:[{id:5},{id:6}],lines:[{id:5,qty:1,color:'azul'},{id:5,qty:1,color:'gris'},{id:6,qty:1}],
    routes:[route('a',2.11,['5']),route('b',8.78,['6']),route('c',6.3,['5'])]});
  assert.equal(await s.start(),true);assert.equal(s.quote().customerShippingCUP,1800);
  assert.deepEqual([...s.requests[0].productIds],['5','6']);
  await s.confirm();assert.equal(s.orders.length,1,s.alerts.join('; '));
  assert.deepEqual(Array.from(s.orders[0].items,x=>x.originId),['c','c','b']);
});
test('no confirmation if there is no route, or if a product has no verified warehouse',async()=>{
  const s=shop({products:[{id:5},{id:6}]});
  await s.ctx.edOfficialOrderPreview('self');await s.confirm();assert.equal(s.orders.length,0);
  await s.ctx.edMainRouteCheckoutCalculate();await s.confirm();assert.equal(s.orders.length,0);
});
test('habitual, saved and recipient addresses stay distinct and GPS is optional',async()=>{
  const s=shop();await s.start();await s.start('location:8');await s.start('1');
  assert.deepEqual(s.requests.map(r=>r.destination.address),['Calle 23 y L','58B entre 45 y 47','Calle 12 y 23']);
  assert.ok(s.requests.every(r=>!('coordinates' in r.destination)));
  const coords={lat:23.13961,lon:-82.38339};await s.start('self',coords);
  assert.deepEqual(s.requests[3].destination.coordinates,coords);
  s.ctx.edCustomerProfile.provincia='Matanzas';assert.equal(await s.start(),false);assert.equal(s.requests.length,4);
});
test('calculator preserves minimum, nearest km, farthest, free shipping, special and new rates',()=>{
  const q=shop().ctx.edStagingDeliveryQuote;
  const normal={normalCupPerKm:200},special={deliveryTariffType:'special'};
  for(const [km,price] of [[0,600],[2.8,600],[3.49,600],[3.5,800],[6.33,1200],[8.78,1800]]) {
    assert.equal(q([{}],[{km}],normal).customerShippingCUP,price);
  }
  const free=q([{freeShipping:true}],[{km:5.3},{km:8.78}],normal);
  assert.equal(free.customerShippingCUP,0);assert.equal(free.messengerCostCUP,1800);assert.equal(free.companyShippingExpenseCUP,1800);
  assert.equal(q([{freeShipping:true},{}],[{km:8.78}],normal).customerShippingCUP,1800);
  assert.equal(q([{}],[{km:8.78}],{normalCupPerKm:250}).customerShippingCUP,2250);
  assert.equal(q([special],[{km:8.78}],{specialCupPerKm:350}).customerShippingCUP,3150);
  for(const [ps,rs] of [[[special],[{km:2}]],[[{},special],[{km:2}]],[[{}],[]],[[{}],[{km:-1}]],[[{}],[{km:NaN}]]]) {
    assert.equal(q(ps,rs,normal).status,'PENDIENTE');
  }
});
test('a late route never changes another address or revives a quote after failure',async()=>{
  const s=shop();let finish;
  s.ctx.window.EDMainRouteClient.calculate=()=>new Promise(resolve=>{finish=resolve});
  await s.ctx.edOfficialOrderPreview('self');const late=s.ctx.edMainRouteCheckoutCalculate();
  await s.ctx.edOfficialOrderPreview('location:8');finish({status:'RUTAS_VIALES_APROXIMADAS',routes:[route('a',7.3,['5'])]});
  assert.equal(await late,false);assert.equal(s.quote(),undefined);
  s.ctx.window.EDMainRouteClient.calculate=async()=>{throw Error('Red no disponible')};
  assert.equal(await s.ctx.edMainRouteCheckoutCalculate(),false);assert.equal(s.quote(),undefined);
  assert.equal(s.el('edMainRouteButton').disabled,false);
});
test('a cart change between calculation and confirmation prevents a saved test order',async()=>{
  const s=shop();await s.start();s.ctx.cart[0].qty++;await s.confirm();assert.equal(s.orders.length,0);
});
test('lists all 15 municipalities and keeps short Havana intersections usable without GPS',()=>{
  const s=shop(),m=s.el('officialMunicipality'),p=s.el('officialProvince'),list=s.el('officialNeighborhood');
  const catalog=vm.runInContext('ED_CUBA_BARRIOS_HABANA',s.ctx);p.value='La Habana';
  assert.equal(Object.keys(catalog).length,15);let count=0;
  for(const [name,labels] of Object.entries(catalog)){
    m.value=name;s.ctx.edUpdateNeighborhoodSuggestions('official');
    for(const label of labels.split('|')){assert.ok(list.innerHTML.includes(label));count++}
  }
  assert.ok(count>=497);
  assert.equal(s.ctx.edHavanaStreet('La Habana','23 y L'),'Calle 23 y L');
});

test('the same crossing in different barrios never changes the route lookup',async()=>{
  const s=shop(),m='Boyeros',address='Calle 1 y 2';
  const row={provincia:'La Habana',municipio:m,direccion:address,nombre_receptor:base.nombre};
  Object.assign(s.ctx.edCustomerProfile,{municipio:m,barrio:'Calabazar',direccion_habitual:address});
  s.ctx.edCustomerDeliveryLocations=[{...row,id:2,barrio:'Calabazar',direccion:address+', Boyeros'},
    {...row,id:3,barrio:'Santiago de las Vegas'}];
  await s.ctx.edOfficialRecipientCheckout();
  assert.doesNotMatch(s.rendered(),/location:2/);
  assert.match(s.rendered(),/location:3/);
  assert.match(s.rendered(),/Calabazar/);
  assert.match(s.rendered(),/Santiago de las Vegas/);
  await s.start('self');await s.start('location:3');
  const {localDestination}=await import('../supabase/functions/ed-geoapify-routing/place-validation.mjs');
  const [a,b]=s.requests.map(r=>localDestination(r.destination));
  assert.equal(a,b,'barrio must not alter the address-only location');
  assert.equal(localDestination({municipality:m,address}),a);
});
