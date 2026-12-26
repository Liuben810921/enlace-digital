// Offline integration tests. Run with Node 24: node --test *.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import { deliveryCache } from "./delivery-cache.mjs";
import { geocode, blockLocation } from "./geocode.mjs";
import { havanaMap, municipalName, normalizedPlaceName, parseStreet, withinMunicipality, isGeocodedPlaceUsable, stripMunicipalitySuffix } from "./place-validation.mjs";

const examples = {
  "Arroyo Naranjo":"10 de Octubre entre 1 y Santa Amalia",
  "Boyeros":"1 Norte entre 1 Sur y 349",
  "Centro Habana":"Galiano #123 entre Neptuno y Concordia",
  "Cerro":"10 de Octubre entre Alejandro Ramírez y Hospital La Dependiente",
  "Cotorro":"Calle 10 entre 101 y 103",
  "Diez de Octubre":"Acosta y Juan Delgado",
  "Guanabacoa":"Calle 10 entre 1 y 3",
  "La Habana Vieja":"Acosta entre Apodaca y Curazao",
  "La Habana del Este":"Calle 10 entre 1 y Cobre",
  "La Lisa":"Calle 101 entre 166 y 202",
  "Marianao":"Calle 100 entre 119 y 123",
  "Playa":"Calle 58 B #1234 entre 45 y 47",
  "Plaza de la Revolución":"Calle 23 y L",
  "Regla":"10 de Octubre entre 27 de Noviembre y Céspedes",
  "San Miguel del Padrón":"Calle 10 entre 1 y 3"
};
test("all 15 municipalities include a real map match, independent of spelling",()=>{
  assert.deepEqual(Object.keys(havanaMap).sort(),Object.keys(examples).sort());
  for(const [m,address] of Object.entries(examples)){
    const point = blockLocation({municipality:m,address});
    assert.ok(point && withinMunicipality(m,point.lat,point.lon),m);
    assert.ok(Object.keys(havanaMap[m].zones).length);
    for(const neighborhood of havanaMap[m].places){
      const candidate={...point,country_code:"cu",city:"La Habana",suburb:neighborhood,
        result_type:"street",rank:{confidence_street_level:0.95}};
      assert.ok(isGeocodedPlaceUsable(candidate,"street",m),m+" / "+neighborhood);
    }
  }
  assert.equal(municipalName("Habana Vieja"),"La Habana Vieja");
  assert.equal(municipalName("Habana del Este"),"La Habana del Este");
  assert.equal(municipalName("10 de octubre"),"Diez de Octubre");
  assert.deepEqual(parseStreet("Galiano 123 e/ Neptuno y Concordia").house,"123");
  assert.deepEqual(parseStreet("Calle 23 esq. a L").cross,["l"]);
  assert.deepEqual(parseStreet("José de la Luz y Caballero #35 entre Sur y Norte").cross,["sur","norte"]);
  assert.equal(parseStreet("José de la Luz y Caballero #35").key,"jose de la luz y caballero");
  assert.ok(blockLocation({municipality:"Plaza de la Revolución",address:"23 y L"}));
  assert.ok(blockLocation({municipality:"Plaza de la Revolución",address:"23 e/ L y M"}));
  assert.ok(blockLocation({municipality:"Playa",address:"5ta Avenida y 42"}));
  assert.equal(blockLocation({municipality:"Habana Vieja",address:"Tacón #1"}),null);
  const old = blockLocation({municipality:"Habana Vieja",address:"Aguacate #105"});
  assert.equal(old?.precision,"address");
});
test("delivery routing ignores barrio and resolves Cortina from the address",()=>{
  const address="Calle Cortina edificio 573 apto 4 entre Ave Acosta y O'Farril";
  const results=["","Mónaco","Santos Suárez"].map(neighborhood=>
    blockLocation({municipality:"Diez de Octubre",neighborhood,address}));
  assert.ok(results.every(Boolean));
  assert.deepEqual(results.map(p=>[p.lat,p.lon,p.precision]),[
    [23.089274,-82.372864,"street"],
    [23.089274,-82.372864,"street"],
    [23.089274,-82.372864,"street"]
  ]);
});
test("Callejón San Juan resolves only for its confirmed Coliseo–Dolores segment",()=>{
  const alley=blockLocation({municipality:"Arroyo Naranjo",
    address:"Callejón San Juan #7b entre Coliseo y Dolores"});
  const mappedStreet=blockLocation({municipality:"Arroyo Naranjo",
    address:"Calle San Juan entre Coliseo y Dolores"});
  assert.ok(alley);
  assert.deepEqual([alley.lat,alley.lon,alley.precision],[23.06670,-82.36141,"street"]);
  assert.ok(Math.abs(alley.lat-mappedStreet.lat)<0.00002);
  assert.ok(Math.abs(alley.lon-mappedStreet.lon)<0.00002);
  assert.equal(blockLocation({municipality:"Arroyo Naranjo",
    address:"Callejón San Juan entre Coliseo y Franklin"}),null);
});
test("verified street points are written to the shared address cache",async()=>{
  const rows=[];
  const db={from(table){assert.equal(table,"ed_delivery_place_cache");return {
    async upsert(entries,options){assert.equal(options.onConflict,"cache_key");rows.push(...entries);return {error:null};}
  };}};
  const cache=deliveryCache(db,"test-secret");
  await cache.savePlace({municipality:"Arroyo Naranjo",neighborhood:"Arroyo Apolo",
    address:"Callejón San Juan #7b entre Coliseo y Dolores"},23.06670,-82.36141,"street");
  assert.equal(rows.length,1);
  assert.equal(rows[0].lat,23.06670);
  assert.equal(rows[0].lon,-82.36141);
  assert.equal(rows[0].precision_type,"street");
  assert.match(rows[0].cache_key,/^[a-f0-9]{64}$/);
});
test("a municipality repeated at the end of the address is stripped before routing",()=>{
  const address="Calle Cortina edificio 573 apto 4 entre Ave Acosta y O' Farril. Diez de Octubre";
  const cleaned=stripMunicipalitySuffix(address,"Diez de Octubre");
  assert.equal(cleaned,"Calle Cortina edificio 573 apto 4 entre Ave Acosta y O' Farril");
  const point=blockLocation({municipality:"Diez de Octubre",address:cleaned});
  assert.ok(point);
  assert.deepEqual([point.lat,point.lon,point.precision],[23.089274,-82.372864,"street"]);
});
test("geocoder search text excludes the selected barrio",async()=>{
  const queries=[];
  await geocode({municipality:"Diez de Octubre",neighborhood:"Mónaco",
    address:"Calle Ejemplo #123 entre Acosta y Cortina"},"test-key",
    async input=>{queries.push(new URL(input).searchParams.get("text")||"");return Response.json({results:[]})});
  assert.ok(queries.length>0);
  assert.ok(queries.every(query=>!query.includes("Mónaco")));
});
test("shared address cache key is independent of barrio",async()=>{
  async function keyFor(neighborhood){
    let captured="";
    const db={from(){const q={select(){return q;},eq(column,value){if(column==="cache_key")captured=value;return q;},async maybeSingle(){return {data:null,error:null};}};return q;}};
    await deliveryCache(db,"test-secret").getPlace({municipality:"Diez de Octubre",neighborhood,
      address:"Calle Cortina edificio 573 apto 4 entre Ave Acosta y O'Farril"});
    return captured;
  }
  assert.equal(await keyFor(""),await keyFor("Mónaco"));
  assert.equal(await keyFor("Mónaco"),await keyFor("Santos Suárez"));
});
test("every unambiguous street, block and building key can be entered as text",()=>{
  for(const [municipality,area] of Object.entries(havanaMap)){
    for(const [k,v] of Object.entries(area.points)){
      if(!Array.isArray(v))continue;
      const [a,b,c]=k.split("/");
      const address=c?a+" entre "+b+" y "+c:b?a+" y "+b:a.replace("#"," #");
      const match=blockLocation({municipality,address});
      assert.ok(match,municipality+" / "+k);
      assert.ok(withinMunicipality(municipality,match.lat,match.lon));
    }
  }
});
test("reject other municipalities, non-Havana and ambiguous address-only intersections",()=>{
  const point=blockLocation({municipality:"Plaza",address:"23 y L"});
  assert.equal(withinMunicipality("Playa",point.lat,point.lon),false);
  assert.equal(blockLocation({province:"Matanzas",municipality:"Plaza",address:"23 y L"}),null);
  assert.equal(blockLocation({municipality:"Playa",address:"Calle 58B e/ 45 y 77"}),null);
  assert.equal(blockLocation({municipality:"Playa",address:"58b entre 45 y 45"}),null);
  let ambiguous=0;
  for (const [m,data] of Object.entries(havanaMap)) {
    for (const [key,options] of Object.entries(data.points)) {
      if(Array.isArray(options)||key.split("/").length!==2)continue;
      const [a,b]=key.split("/");
      const address=a+" y "+b;
      if (parseStreet(address).key!==a || parseStreet(address).cross[0]!==b) continue;
      assert.equal(blockLocation({municipality:m,address}),null,m+" "+key);
      ambiguous++;
      for(const zone of Object.keys(options)){
        assert.equal(blockLocation({municipality:m,address,neighborhood:zone}),null,m+" "+key+" "+zone);
      }
    }
  }
  assert.ok(ambiguous>0);
});

const code = stripTypeScriptTypes(readFileSync(new URL("./index.ts",import.meta.url),"utf8").replace(/^import .*$/gm,""));
function shop(options={}){
  const tables=new Map(), calls={search:0,route:0,credits:0};
  const depot={id:"warehouse",name:"Almacén",lat:23.13,lon:-82.38};
  let user=1, handler, provider=[];
  const db={
    async rpc(name,params){
      if(name==="ed_cliente_sesion_privada")return {data:{numero:user,nombre:"Prueba "+user,telefono:"00000000"}};
      if(name==="ed_geoapify_route_origins_for_product")return {data:options.origins?.(params.p_product_id,depot)??[depot]};
      if(name==="ed_geoapify_route_origin_valid")return {data:[depot]};
      if(name==="ed_reserve_geoapify_credits"){calls.credits+=params.p_credits;return {data:options.allowCredits!==false}}
      throw Error(name);
    },
    from(table){
      if(!tables.has(table))tables.set(table,[]);
      const all=tables.get(table),where=[];
      const rows=()=>all.filter(r=>where.every(fn=>fn(r)));
      return {
        select(){return this},eq(k,v){where.push(r=>r[k]===v);return this},limit(){return this},
        maybeSingle(){return {data:rows()[0]??null}},
        in(key,keys){return {data:rows().filter(r=>keys.includes(r[key]))}},
        insert(row){this.added={...row,id:all.length+1};all.push(this.added);return this},
        single(){return {data:this.added}},
        update(values){this.pending=values;return this},
        then(f){for(const row of rows())Object.assign(row,this.pending);f({error:null})},
        upsert(entries,options){
          for(const e of entries){
            const found=all.find(r=>options.onConflict.split(",").every(k=>r[k]===e[k]));
            if(!found)all.push({...e});
            else if(!options.ignoreDuplicates)Object.assign(found,e);
          }
          return {error:null};
        }
      };
    }
  };
  const fetch=async url=>{
    if(url.pathname==="/v1/routing"){
      calls.route++;
      if(options.road)return options.road();
      return Response.json({features:[{geometry:{type:"LineString"},properties:{distance:8780,time:840}}]});
    }
    calls.search++;
    return Response.json({results:provider});
  };
  runInNewContext(code,{createClient:()=>db,Deno:{env:{get:()=> "offline"},serve:fn=>{handler=fn}},
    normalizedPlaceName,municipalName,withinMunicipality,parseStreet,stripMunicipalitySuffix,deliveryCache,
    geocode:(dest,key)=>geocode(dest,key,fetch),blockLocation,URL,Request,Response,Headers,AbortSignal,TextEncoder,crypto,fetch,console});
  async function request(id,dest,selection={productIds:["11"]}){
    user=id;
    const req=new Request("https://example.invalid/route",{method:"POST",
      headers:{origin:"https://liuben810921.github.io",authorization:"Bearer "+"a".repeat(64),"content-type":"application/json"},
      body:JSON.stringify({...selection,destination:{province:"La Habana",...dest}})});
    return (await handler(req)).json();
  }
  return {request,calls,depot,tables,provider,handler};
}
test("all municipalities use OSM before the provider, with reusable road distances", async()=>{
  const s=shop();
  for(const [municipality,address] of Object.entries(examples)){
    const a=await s.request(1,{municipality,address});
    assert.equal(a.routes[0]?.billableKm,9,municipality);
    const before={...s.calls};
    const b=await s.request(2,{municipality,address,references:"Privado"});
    assert.deepEqual(b.routes,a.routes);
    assert.deepEqual(s.calls,before);
  }
  assert.equal(s.calls.search,0);
  assert.equal(s.calls.route,15);
  assert.equal(s.calls.credits,15);
});
test("text geocoding is reusable across accounts, personal details stay separate and a moved warehouse gets a new route",async()=>{
  const s=shop(),dest={municipality:"Plaza de la Revolución",neighborhood:"Vedado",address:"Calle Ejemplo #112"};
  s.provider.push({country_code:"cu",city:"Havana",suburb:"Vedado",lat:23.139612,lon:-82.383393,street:"Ejemplo",
    housenumber:"112",result_type:"building",rank:{confidence:1}});
  const a=await s.request(1,{...dest,references:"Puerta A",name:"Un cliente"});
  assert.equal(a.routes[0].km,8.78);
  assert.ok(s.calls.search>0);
  const before={...s.calls};
  const b=await s.request(1,{...dest,references:"Puerta A",name:"Un cliente"});
  assert.equal(b.cache.reused,1);
  s.provider.length=0;
  const c=await s.request(2,{...dest,references:"Privado",name:"Otra persona",phone:"12345678"});
  assert.deepEqual(a.routes,c.routes);
  assert.deepEqual(s.calls,before);
  assert.equal(s.tables.get("clientes_direcciones_entrega").length,2);
  for(const table of ["ed_delivery_place_cache","ed_delivery_distance_cache"]){
    const entries=s.tables.get(table);
    assert.equal(entries.length,1);
    assert.match(entries[0].cache_key,/^[a-f0-9]{64}$/);
    assert.doesNotMatch(JSON.stringify(entries),/Privado|Puerta|Ejemplo|cliente|persona|Vedado|12345678/);
  }
  s.depot.lon-=0.01;
  await s.request(2,dest);
  assert.equal(s.calls.route,before.route+1);
  assert.equal(s.calls.search,before.search);
  const other=await s.request(3,{...dest,address:"Calle Ejemplo #113"});
  assert.equal(other.status,"PENDIENTE");
});
test("manual GPS is private and an unmatched intersection cannot be replaced by a whole street",async()=>{
  const s=shop(),dest={municipality:"Plaza de la Revolución",address:"Calle Ejemplo #222 entre Norte y Sur"};
  const coordinates={lat:23.139612,lon:-82.383393};
  const first=await s.request(1,{...dest,coordinates});
  assert.equal(first.destination.precision,"coordinates");
  assert.equal(s.tables.get("ed_delivery_place_cache")?.length||0,0);
  s.provider.push({...coordinates,country_code:"cu",street:"Ejemplo",result_type:"street",rank:{confidence_street_level:1}});
  assert.equal((await s.request(2,dest)).status,"PENDIENTE");
  assert.equal((await s.request(3,{...dest,municipality:"Playa",coordinates})).status,"PENDIENTE");
  assert.equal(s.calls.route,1);
});

const vedado={municipality:"Plaza de la Revolución",address:"Calle 23 y L"};
test("a cache hit rechecks products and cannot transfer another product's warehouse",async()=>{
  const s=shop({origins:(id,d)=>id==="inactive"?[]:[d]});
  let a=await s.request(1,vedado,{productIds:["11","12"]});
  assert.deepEqual(a.routes[0].productIds,["11","12"]);
  let b=await s.request(2,vedado,{productIds:["13"]});
  assert.deepEqual(b.routes[0].productIds,["13"]);
  const c=await s.request(3,vedado,{productIds:["inactive"]});
  assert.equal(c.reason,"PRODUCT_ORIGIN_NOT_VERIFIED");
  assert.equal(s.calls.route,1);
});
test("a table-valued warehouse lookup must return the requested warehouse",async()=>{
  const s=shop(),selection=id=>({assignments:[{productId:"11",originId:id}]});
  assert.equal((await s.request(1,vedado,selection("wrong"))).reason,"PRODUCT_ORIGIN_NOT_VERIFIED");
  const a=await s.request(1,vedado,selection("warehouse"));
  assert.deepEqual(a.routes[0].productIds,["11"]);
});
test("incomplete road data never triggers a minimum fee or a cached route",async()=>{
  for(const distance of [null,"",false,-1,300001]){
    const s=shop({road:()=>Response.json({features:[{geometry:{type:"LineString"},properties:{distance,time:10}}]})});
    const a=await s.request(1,vedado);
    assert.equal(a.reason,"ROAD_ROUTE_NOT_AVAILABLE",JSON.stringify(distance));
    assert.equal(s.tables.get("ed_delivery_distance_cache")?.length||0,0);
  }
});
test("budget, timeout and provider failure never return a quote",async()=>{
  for(const [options,reason] of [
    [{allowCredits:false},"MAIN_DAILY_ROUTE_BUDGET_EXHAUSTED"],
    [{road:()=>{throw Error("timeout")}},"ROUTING_UNAVAILABLE"],
    [{road:()=>new Response(null,{status:503})},"ROUTING_PROVIDER_ERROR"]
  ]){
    const s=shop(options),a=await s.request(1,vedado);
    assert.equal(a.reason,reason);assert.deepEqual(a.routes,[]);
    if(options.allowCredits===false)assert.equal(s.calls.route,0);
  }
});
test("customer's own cached route and another customer's shared route work with no credits",async()=>{
  const options={allowCredits:true},s=shop(options);
  const first=await s.request(1,vedado);options.allowCredits=false;
  for(const id of [1,2])assert.deepEqual((await s.request(id,vedado)).routes,first.routes);
  assert.deepEqual(s.calls,{search:0,route:1,credits:1});
});
test("missing session, missing warehouse, outside Havana and duplicate products never reach maps",async()=>{
  const s=shop(),origin="https://liuben810921.github.io";
  const preflight=await s.handler(new Request("https://example.invalid",{method:"OPTIONS",headers:{origin}}));
  assert.equal(preflight.status,204);assert.equal(preflight.headers.get("access-control-allow-origin"),origin);
  const r=await s.handler(new Request("https://example.invalid",{method:"POST",headers:{origin,"content-type":"application/json"},body:"{}"}));
  assert.equal(r.status,401);
  assert.equal((await s.request(1,vedado,{productIds:[]})).status,"PENDIENTE");
  assert.equal((await s.request(1,{...vedado,province:"Matanzas"})).status,"PENDIENTE");
  assert.equal((await s.request(1,vedado,{productIds:["5","5"]})).status,"PENDIENTE");
  assert.deepEqual(s.calls,{search:0,route:0,credits:0});
});
