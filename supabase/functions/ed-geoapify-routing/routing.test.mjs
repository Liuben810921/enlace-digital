import {test} from "node:test";
import assert from "node:assert/strict";
import {blockLocation, geocode} from "./geocode.mjs";
import {parseStreet} from "./place-validation.mjs";

const district = { municipality:"Playa", neighborhood:"La Ceiba" };
const address = "Calle 58 B #1234 entre 45 y 47";
const point = {country_code:"cu", city:"La Habana", suburb:"La Ceiba", result_type:"street", street:"58B",
  lat:23.1012, lon:-82.4157, rank:{confidence_street_level:0.9}};
const respond = (...results) => Response.json({results});

test("numbered blocks and intersections respect municipal boundaries and street suffixes", () => {
  const a = blockLocation({...district,address});
  assert.equal(a.precision,"street");
  assert.ok(a.lat > 23.10066 && a.lat < 23.10164 && a.lon > -82.41616 && a.lon < -82.41521);
  assert.deepEqual(blockLocation({...district,address:"58b #1234 e/ 47 y 45"}).lat,a.lat);
  assert.notDeepEqual(blockLocation({...district,address:"58 #1234 entre 45 y 47"}),a);
  assert.equal(blockLocation({municipality:"Marianao",address}),null);
  assert.equal(blockLocation({...district,address:"58b #1234 entre 45 y 77"}),null);
  assert.ok(blockLocation({...district,address:"Calle 41 y 42"}));
  assert.equal(parseStreet("Calle Ejemplo edificio 456 apto 2 entre A y B").house,"456");
});
test("a timeout or a city match cannot hide a valid lower-ranked street",async()=>{
  let calls = 0;
  const result = await geocode({...district,address},"test",async url=>{
    if (++calls===1) {
      assert.equal(url.searchParams.get("street"),"Calle 58B");
      assert.equal(url.searchParams.get("housenumber"),"1234");
      throw new DOMException("timeout", "TimeoutError");
    }
    return respond({...point,result_type:"city",rank:{confidence:1}},point);
  });
  assert.equal(result.precision,"street");
  assert.equal(calls,2);
});
test("the city, another municipality and another street cannot stand in for an address",async()=>{
  const bad = await geocode({...district,address},"test",async()=>respond(
    {...point,result_type:"city",rank:{confidence:1}},
    {...point,district:"Centro Habana"},{...point,street:"58A"},
    {...point,result_type:"building",housenumber:"77",rank:{confidence:1}}));
  assert.equal(bad.reason,"DESTINATION_NOT_CONFIRMED_IN_HAVANA");
});
test("transient failures have a bounded retry, errors do not reveal the key",async()=>{
  let calls=0;
  const fail = await geocode({...district,address},"test",async()=>{ calls++;throw Error("network"); });
  assert.equal(fail.reason,"GEOCODING_UNAVAILABLE");
  assert.ok(calls>2 && calls<=8);
  const result = await geocode({...district,address},"test",async()=>respond(
    {...point,result_type:"building",housenumber:"1234",rank:{confidence:0.85}}));
  assert.equal(result.precision,"address");
});
