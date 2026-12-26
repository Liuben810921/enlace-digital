import { municipalName, normalizedPlaceName, withinMunicipality } from "./place-validation.mjs";

const enc = new TextEncoder();
const places = "ed_delivery_place_cache";
const roads = "ed_delivery_distance_cache";

// Only the backend can compute these keys. Do not log them or expose cache hits
// across accounts. References, phones, recipient names and accounts never enter.
export function deliveryCache(db, secret) {
  const hmac = crypto.subtle.importKey("raw", enc.encode(secret), {name:"HMAC", hash:"SHA-256"}, false, ["sign"]);
  async function digest(parts) {
    const signature = await crypto.subtle.sign("HMAC", await hmac, enc.encode(JSON.stringify(parts)));
    return Array.from(new Uint8Array(signature), v => v.toString(16).padStart(2,"0")).join("");
  }
  async function placeKey(dest) {
    // Keep house markers, street suffixes, apartment numbers and cross streets distinct.
    const text = dest.address.normalize("NFC").toLowerCase().trim()
      .replace(/\s+/g, " ").replace(/\s*#\s*/g, "#").replace(/\s*,\s*/g, ",");
    return digest(["havana-text-v1", municipalName(dest.municipality), normalizedPlaceName(dest.neighborhood), text]);
  }
  async function legacyPlaceKey(dest) {
    // Before barrios became selectable, confirmed addresses were cached with
    // an empty neighborhood. Keep that exact-address cache reusable so adding
    // a barrio in the UI does not force a previously verified address through
    // geocoding again.
    const text = dest.address.normalize("NFC").toLowerCase().trim()
      .replace(/\s+/g, " ").replace(/\s*#\s*/g, "#").replace(/\s*,\s*/g, ",");
    return digest(["havana-text-v1", municipalName(dest.municipality), "", text]);
  }
  async function store(table, rows) {
    // Immutable entries. A concurrent insertion of the same key is harmless.
    if (!rows.length) return;
    const {error} = await db.from(table).upsert(rows, {onConflict:"cache_key", ignoreDuplicates:true});
    if (error) console.warn("Delivery cache write unavailable", table);
  }
  async function getPlace(dest) {
    const lookup = async key => db.from(places).select("lat,lon,precision_type")
      .eq("cache_key",key).maybeSingle();
    let {data,error} = await lookup(await placeKey(dest));
    if (!error && !data && dest.neighborhood) {
      const legacy = await lookup(await legacyPlaceKey(dest));
      data = legacy.data;
      error = legacy.error;
      // A neighborhood-free legacy entry is reused only for an exact building
      // match. A street-centre entry could refer to another area with the same
      // road name and must be geocoded with the selected barrio context.
      if (data && data.precision_type !== "address") data = null;
    }
    if (error) console.warn("Delivery place cache unavailable");
    if (error || !data || !["address","street"].includes(data.precision_type) ||
        !withinMunicipality(dest.municipality,data.lat,data.lon)) return null;
    return {lat:data.lat,lon:data.lon,precision:data.precision_type,
      formatted:[dest.address,dest.neighborhood,dest.municipality,"La Habana"].filter(Boolean).join(", ")};
  }
  async function savePlace(dest,lat,lon,precision) {
    // Never promote a user-supplied coordinate into a shared address.
    if (dest.coordinates || !["address","street"].includes(precision) ||
        !withinMunicipality(dest.municipality,lat,lon)) return;
    await store(places,[{cache_key:await placeKey(dest),lat,lon,precision_type:precision}]);
  }
  async function distances(origins,lat,lon,version,precision) {
    const keyed = await Promise.all([...origins.values()].map(async origin => {
      const key = await digest(["road",version,origin.id,Number(origin.lat),Number(origin.lon),lat,lon]);
      return [key,origin];
    }));
    const points = new Map(keyed);
    const {data,error} = await db.from(roads).select("cache_key,meters,seconds").in("cache_key",[...points.keys()]);
    if (error) console.warn("Delivery distance cache unavailable");
    const found = new Map();
    for (const row of (error ? [] : data ?? [])) {
      const origin = points.get(row.cache_key);
      if (!origin || !Number.isSafeInteger(row.meters) || row.meters<0 || row.meters>300000 ||
          !Number.isSafeInteger(row.seconds) || row.seconds<0) continue;
      const km = row.meters/1000;
      found.set(origin.id,{originId:origin.id,originName:origin.name,km,billableKm:Math.max(3,Math.round(km)),
        durationSeconds:row.seconds,provider:"Geoapify",status:precision==="street"?"approximate":"verified",precision});
    }
    const missing = keyed.filter(([,o])=>!found.has(o.id));
    return {found, async save(routes) {
      const rows = [];
      for (const [key,origin] of missing) {
        const route = routes.get(origin.id);
        if (route) rows.push({cache_key:key,meters:Math.round(route.km*1000),seconds:route.durationSeconds});
      }
      await store(roads,rows);
    }};
  }
  return {getPlace,savePlace,distances};
}
