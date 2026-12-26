import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.10";
import { deliveryCache } from "./delivery-cache.mjs";
import { normalizedPlaceName, municipalName, withinMunicipality, parseStreet, stripMunicipalitySuffix } from "./place-validation.mjs";
import { blockLocation, geocode } from "./geocode.mjs";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const GEOAPIFY_KEY = Deno.env.get("GEOAPIFY_API_KEY") ?? "";
const ALLOWED_ORIGIN = "https://liuben810921.github.io";
const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const BOUNDS = { latMin: 22.7, latMax: 23.3, lonMin: -83.0, lonMax: -81.9 };
const jsonHeaders = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Vary": "Origin" };

function reply(status: number, body: unknown, origin?: string | null) {
  const headers = new Headers(jsonHeaders);
  if (origin) headers.set("Access-Control-Allow-Origin", origin);
  return new Response(JSON.stringify(body), { status, headers });
}
function inBounds(lat: number, lon: number) {
  return Number.isFinite(lat) && Number.isFinite(lon) && lat >= BOUNDS.latMin && lat <= BOUNDS.latMax && lon >= BOUNDS.lonMin && lon <= BOUNDS.lonMax;
}
async function sha256(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, "0")).join("");
}
function managerRouteLog(stage: string, details: Record<string, unknown>) {
  console.info("ed_manager_quote", JSON.stringify({ stage, ...details }));
}
function pending(reason: string) {
  return { status: "PENDIENTE", reason, routes: [], destination: null };
}
const ROUTE_CACHE_VERSION = "geoapify-drive-v1";
async function ensureDeliveryAddress(customer: any, destination: any, coordinates: { lat: number; lon: number } | null, routeAddress: string) {
  const query = db.from("clientes_direcciones_entrega").select("id,cliente_numero,nombre_receptor,telefono_receptor,provincia,municipio,barrio,direccion,referencias,latitud,longitud,geocodificacion_precision,geocodificacion_direccion")
    .eq("cliente_numero", customer.numero).eq("provincia", destination.province.trim())
    .eq("municipio", destination.municipality.trim()).eq("barrio", destination.neighborhood)
    .eq("direccion", destination.address.trim()).eq("referencias", destination.references).limit(1).maybeSingle();
  const { data: existing, error: lookupError } = await query;
  if (lookupError) return { data: null, error: true };
  const name = String(destination.name || customer.nombre || "").trim().slice(0, 150) || "Cliente";
  const phone = String(destination.phone || customer.telefono || "").trim().slice(0, 30);
  const now = new Date().toISOString();
  if (existing) {
    const updates: any = { usado_en: now };
    if (coordinates) {
      updates.latitud = coordinates.lat;
      updates.longitud = coordinates.lon;
      updates.geocodificacion_precision = "coordinates";
      updates.geocodificacion_direccion = routeAddress.slice(0, 500);
    }
    const { error } = await db.from("clientes_direcciones_entrega").update(updates)
      .eq("id", existing.id).eq("cliente_numero", customer.numero);
    if (error) return { data: null, error: true };
    return { data: { ...existing, ...updates }, error: false };
  }
  const row: any = {
    cliente_numero: customer.numero, nombre_receptor: name, telefono_receptor: phone,
    provincia: destination.province.trim(), municipio: destination.municipality.trim(),
    barrio: destination.neighborhood, direccion: destination.address.trim(),
    referencias: destination.references, usado_en: now
  };
  if (coordinates) {
    row.latitud = coordinates.lat;
    row.longitud = coordinates.lon;
    row.geocodificacion_precision = "coordinates";
    row.geocodificacion_direccion = routeAddress.slice(0, 500);
  }
  const { data, error } = await db.from("clientes_direcciones_entrega").insert(row)
    .select("id,cliente_numero,nombre_receptor,telefono_receptor,provincia,municipio,barrio,direccion,referencias,latitud,longitud,geocodificacion_precision,geocodificacion_direccion")
    .single();
  return { data: error ? null : data, error: !!error };
}
async function readRouteCache(addressId: number, origins: Map<string, { id: string; name: string; lat: number; lon: number }>, lat: number, lon: number) {
  const { data, error } = await db.from("clientes_direcciones_rutas").select("punto_salida_id,origen_latitud,origen_longitud,destino_latitud,destino_longitud,distancia_km,duracion_segundos,precision_destino,version_ruta")
    .eq("direccion_entrega_id", addressId).eq("version_ruta", ROUTE_CACHE_VERSION)
    .in("punto_salida_id", [...origins.keys()]);
  if (error) return { error: true, routes: new Map<string, any>() };
  const routes = new Map<string, any>();
  for (const row of data ?? []) {
    const origin = origins.get(row.punto_salida_id);
    if (!origin || row.distancia_km == null || row.duracion_segundos == null ||
        !Number.isFinite(Number(row.distancia_km)) || Number(row.distancia_km)<0 || Number(row.distancia_km)>300 ||
        !Number.isSafeInteger(Number(row.duracion_segundos)) || Number(row.duracion_segundos)<0 ||
        Number(row.origen_latitud) !== origin.lat || Number(row.origen_longitud) !== origin.lon ||
        Number(row.destino_latitud) !== lat || Number(row.destino_longitud) !== lon) continue;
    routes.set(origin.id, {
      originId: origin.id, originName: origin.name, km: Number(row.distancia_km), billableKm: Math.max(3, Math.round(Number(row.distancia_km))),
      durationSeconds: Number(row.duracion_segundos), provider: "Geoapify",
      status: row.precision_destino === "street" ? "approximate" : "verified",
      precision: row.precision_destino
    });
  }
  return { error: false, routes };
}
Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  const cors = origin === ALLOWED_ORIGIN ? origin : null;
  if (req.method === "OPTIONS") {
    const headers = new Headers({ ...jsonHeaders, "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info", "Access-Control-Max-Age": "300" });
    if (cors) headers.set("Access-Control-Allow-Origin", cors);
    return new Response(null, { status: 204, headers });
  }
  if (req.method !== "POST") return reply(405, pending("METHOD_NOT_ALLOWED"), cors);
  if (!cors) return reply(403, pending("ORIGIN_NOT_ALLOWED"));
  if (!SUPABASE_URL || !SERVICE_KEY) return reply(503, pending("MAIN_DATABASE_UNAVAILABLE"), cors);
  const media = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (media !== "application/json") return reply(415, pending("JSON_REQUIRED"), cors);
  const bearer = (req.headers.get("authorization") ?? "").match(/^Bearer ([a-f0-9]{64})$/i)?.[1] ?? "";
  if (!bearer) return reply(401, pending("CUSTOMER_SESSION_REQUIRED"), cors);
  let raw = "";
  try {
    raw = await req.text();
    if (new TextEncoder().encode(raw).length > 12288) return reply(413, pending("BODY_TOO_LARGE"), cors);
  } catch { return reply(400, pending("INVALID_BODY"), cors); }
  let input: any;
  try { input = JSON.parse(raw); } catch { return reply(400, pending("INVALID_JSON"), cors); }
  if (input?.purpose === "manager-warehouses") {
    const session = await db.rpc("ed_gestor_sesion_privada", { p_token_hash: await sha256(bearer), p_revocar: false });
    if (session.error || !session.data?.numero) return reply(401, pending("MANAGER_SESSION_INVALID"), cors);
    const limit = await db.rpc("ed_cliente_limite_privado", { p_clave: "gestor-almacenes:" + await sha256(bearer), p_max: 30, p_ventana_seg: 60 });
    if (limit.error || limit.data !== true) return reply(429, pending("MANAGER_QUOTE_RATE_LIMIT"), cors);
    const list = await db.from("ed_delivery_warehouses").select("warehouse_number,latitude,longitude").eq("active", true).order("warehouse_number");
    if (list.error || !Array.isArray(list.data)) return reply(503, pending("WAREHOUSES_UNAVAILABLE"), cors);
    return reply(200, { warehouses: list.data.filter(w => w.warehouse_number && w.latitude != null && w.longitude != null && inBounds(Number(w.latitude), Number(w.longitude))).map(w => ({ number: Number(w.warehouse_number) })) }, cors);
  }
  const managerQuote = input?.purpose === "manager-quote";
  const managerAddressQuote = managerQuote && input?.productIds === undefined && input?.assignments === undefined;
  const destination = input?.destination;
  const assignments = input?.assignments;
  const productIds = input?.productIds;
  const resolveByProduct = Array.isArray(productIds);
  const suppliedCoordinates = destination?.coordinates;
  const hasCoordinates = suppliedCoordinates !== undefined;
  const neighborhood = typeof destination?.neighborhood === "string" ? destination.neighborhood.trim() : "";
  const references = typeof destination?.references === "string" ? destination.references.trim() : "";
  const streetAddress = stripMunicipalitySuffix(typeof destination?.address === "string" ? destination.address : "", destination?.municipality);
  const routeAddress = [streetAddress, references].filter(Boolean).join(", ");
  const normalizedDestination = destination && typeof destination === "object" ? {
    ...destination, address: streetAddress, neighborhood, references
  } : null;
  if (!destination || typeof destination !== "object" || typeof destination.address !== "string" ||
      typeof destination.municipality !== "string" || typeof destination.province !== "string" ||
      destination.province !== "La Habana" || streetAddress.length < 8 || streetAddress.length > 500 ||
      neighborhood.length > 150 || references.length > 500 || routeAddress.length > 800 ||
      !municipalName(destination.municipality) || destination.municipality.length > 100 ||
      (destination.name !== undefined && (typeof destination.name !== "string" || destination.name.length > 150)) ||
      (destination.phone !== undefined && (typeof destination.phone !== "string" || destination.phone.length > 30)) ||
      (hasCoordinates && (!suppliedCoordinates || typeof suppliedCoordinates !== "object" || Array.isArray(suppliedCoordinates) ||
        !Number.isFinite(Number(suppliedCoordinates.lat)) || !Number.isFinite(Number(suppliedCoordinates.lon)) ||
        !withinMunicipality(destination.municipality, Number(suppliedCoordinates.lat), Number(suppliedCoordinates.lon)))) ||
      (resolveByProduct && (assignments !== undefined || productIds.length < 1 || productIds.length > 20 ||
        productIds.some((id: unknown) => typeof id !== "string" || id.length < 1 || id.length > 160) ||
        new Set(productIds).size !== productIds.length)) ||
      (!managerAddressQuote && !resolveByProduct && (!Array.isArray(assignments) || assignments.length < 1 || assignments.length > 20))) {
    return reply(400, pending("INVALID_DELIVERY_CONTEXT"), cors);
  }
  if (managerQuote && !managerAddressQuote && !resolveByProduct) return reply(400, pending("INVALID_DELIVERY_CONTEXT"), cors);
  const seen = new Set<string>();
  if (!resolveByProduct && !managerAddressQuote) {
    for (const item of assignments) {
      if (!item || typeof item.productId !== "string" || item.productId.length < 1 || item.productId.length > 160 ||
          typeof item.originId !== "string" || item.originId.length < 1 || item.originId.length > 160) return reply(400, pending("INVALID_ASSIGNMENT"), cors);
      const key = item.productId + "\u0000" + item.originId;
      if (seen.has(key)) return reply(400, pending("DUPLICATE_ASSIGNMENT"), cors);
      seen.add(key);
    }
  }
  const tokenHash = await sha256(bearer);
  let customer: any = null;
  if (managerQuote) {
    const session = await db.rpc("ed_gestor_sesion_privada", { p_token_hash: tokenHash, p_revocar: false });
    if (session.error || !session.data?.numero) return reply(401, pending("MANAGER_SESSION_INVALID"), cors);
    const limit = await db.rpc("ed_cliente_limite_privado", { p_clave: "gestor-ruta:" + tokenHash, p_max: 30, p_ventana_seg: 60 });
    if (limit.error || limit.data !== true) return reply(429, pending("MANAGER_QUOTE_RATE_LIMIT"), cors);
  } else {
    const session = await db.rpc("ed_cliente_sesion_privada", { p_token_hash: tokenHash, p_revocar: false });
    if (session.error || !session.data?.numero) return reply(401, pending("CUSTOMER_SESSION_INVALID"), cors);
    customer = session.data;
  }

  const origins = new Map<string, { id: string; name: string; lat: number; lon: number }>();
  // Rebuild the current product links on every request. Distances can be
  // shared across customers but a cached route must never assign a product.
  const productsByOrigin = new Map<string, Set<string>>();
  function link(originId: string, productId: string) {
    const ids = productsByOrigin.get(originId) ?? new Set<string>();
    ids.add(productId);
    productsByOrigin.set(originId, ids);
  }
  if (managerAddressQuote) {
    // General estimates use the configured main warehouse, without product associations.
    const number = input?.warehouseNumber;
    if (number !== undefined && (!Number.isSafeInteger(number) || number < 1)) return reply(400, pending("INVALID_WAREHOUSE"), cors);
    let query = db.from("ed_delivery_warehouses").select("id,name,warehouse_number,latitude,longitude").eq("active", true);
    query = number === undefined ? query.eq("name", "Almacén Principal") : query.eq("warehouse_number", number);
    const main = await query.limit(2);
    if (main.error || !Array.isArray(main.data) || main.data.length !== 1) return reply(409, pending("MAIN_WAREHOUSE_NOT_VERIFIED"), cors);
    const w = main.data[0];
    if (!w.id || w.latitude == null || w.longitude == null || !inBounds(Number(w.latitude), Number(w.longitude))) return reply(409, pending("MAIN_WAREHOUSE_NOT_VERIFIED"), cors);
    origins.set(w.id, { id: w.id, name: "Almacén N.º " + w.warehouse_number, lat: Number(w.latitude), lon: Number(w.longitude) });
  } else if (resolveByProduct) {
    for (const productId of productIds as string[]) {
      const resolved = await db.rpc("ed_geoapify_route_origins_for_product", { p_product_id: productId });
      if (resolved.error || !Array.isArray(resolved.data) || !resolved.data.length) return reply(409, pending("PRODUCT_ORIGIN_NOT_VERIFIED"), cors);
      for (const origin of resolved.data) {
        if (!origin || typeof origin.id !== "string" || !origin.id || !inBounds(Number(origin.lat), Number(origin.lon))) return reply(409, pending("PRODUCT_ORIGIN_NOT_VERIFIED"), cors);
        link(origin.id, productId);
        origins.set(origin.id, { id: origin.id, name: String(origin.name || origin.id), lat: Number(origin.lat), lon: Number(origin.lon) });
      }
    }
  } else {
    for (const item of assignments) {
      const checked = await db.rpc("ed_geoapify_route_origin_valid", { p_product_id: item.productId, p_origin_id: item.originId });
      const result = Array.isArray(checked.data) ? (checked.data.length===1 ? checked.data[0] : null) : checked.data;
      if (checked.error || result?.id !== item.originId || !inBounds(Number(result.lat), Number(result.lon))) {
        return reply(409, pending("PRODUCT_ORIGIN_NOT_VERIFIED"), cors);
      }
      link(item.originId,item.productId);
      origins.set(item.originId,{id:item.originId,name:String(result.name||item.originId),lat:Number(result.lat),lon:Number(result.lon)});
    }
  }
  if (origins.size < 1 || origins.size > 10) return reply(400, pending("TOO_MANY_ORIGINS"), cors);

  const savedAddress = managerQuote
    ? { error: false, data: { id: null, latitud: null, longitud: null, geocodificacion_precision: null, geocodificacion_direccion: null } }
    : await ensureDeliveryAddress(customer, normalizedDestination,
      hasCoordinates ? { lat: Number(suppliedCoordinates.lat), lon: Number(suppliedCoordinates.lon) } : null, routeAddress);
  if (savedAddress.error || !savedAddress.data) return reply(503, pending("DESTINATION_CACHE_UNAVAILABLE"), cors);
  const deliveryAddress = savedAddress.data;
  const shared = deliveryCache(db, SERVICE_KEY);
  let storeTextPoint = false;
  const specifiedCross = parseStreet(streetAddress).cross.length > 0;

  let place: any = null;
  let routePrecision = "address";
  let needsSave = false;
  const savedPrecision = deliveryAddress.geocodificacion_precision;
  const savedLabel = normalizedPlaceName(deliveryAddress.geocodificacion_direccion);
  const savedPointOK = withinMunicipality(destination.municipality, Number(deliveryAddress.latitud), Number(deliveryAddress.longitud)) &&
    (savedPrecision === "coordinates" || (["street", "address"].includes(savedPrecision) && !!savedLabel &&
      !["havana", "la habana", "havana cuba", "la habana cuba", "havana la habana cuba"].includes(savedLabel)));
  const block = blockLocation(normalizedDestination);
  if (managerQuote) {
    const parsed = parseStreet(streetAddress);
    managerRouteLog("destination", { municipalityKnown: !!municipalName(destination.municipality), hasNeighborhood: !!neighborhood, streetKey: parsed.key, crossCount: parsed.cross.length, localResolved: !!block, localPrecision: block?.precision ?? null });
  }
  if (hasCoordinates) {
    place = { lat: Number(suppliedCoordinates.lat), lon: Number(suppliedCoordinates.lon), formatted: routeAddress };
    routePrecision = "coordinates";
  } else if (block && (!savedPointOK || savedPrecision === "street")) {
    place = block;
    routePrecision = block.precision;
    storeTextPoint = true;
    needsSave = deliveryAddress.latitud !== block.lat || deliveryAddress.longitud !== block.lon || savedPrecision !== routePrecision;
  } else if (savedPointOK && !(specifiedCross && savedPrecision === "street")) {
    // Stored matches lack the original provider ranking. Check the coordinates
    // and precision before reuse, even when a new warehouse needs a route.
    place = { lat: Number(deliveryAddress.latitud), lon: Number(deliveryAddress.longitud),
      formatted: String(deliveryAddress.geocodificacion_direccion || routeAddress) };
    routePrecision = savedPrecision;
    storeTextPoint = savedPrecision !== "coordinates";
  } else {
    place = await shared.getPlace(normalizedDestination);
    if (place) {
      routePrecision = place.precision;
      needsSave = true;
    }
  }

  if (!place) {
    if (!GEOAPIFY_KEY) return reply(503, pending("GEOAPIFY_API_KEY_NOT_CONFIGURED"), cors);
    const reservation = await db.rpc("ed_reserve_geoapify_credits", { p_credits: 8 });
    if (reservation.error || reservation.data !== true) return reply(429, pending("MAIN_DAILY_ROUTE_BUDGET_EXHAUSTED"), cors);
    const match = await geocode(normalizedDestination, GEOAPIFY_KEY);
    if (managerQuote) managerRouteLog("geocode_fallback", { found: !!match.place, reason: match.reason ?? null, precision: match.precision ?? null });
    // Do not bill a generic street centre when a specific crossing could not be resolved.
    if (!match.place || (specifiedCross && match.precision !== "address")) {
      const reason = match.reason || "DESTINATION_NOT_CONFIRMED_IN_HAVANA";
      return reply(reason === "DESTINATION_NOT_CONFIRMED_IN_HAVANA" ? 200 : 502, pending(reason), cors);
    }
    place = match.place;
    routePrecision = match.precision ?? "street";
    storeTextPoint = true;
    needsSave = true;
  }
  const lat = Number(place.lat), lon = Number(place.lon);
  if (!withinMunicipality(destination.municipality, lat, lon)) return reply(200, pending("DESTINATION_NOT_CONFIRMED_IN_HAVANA"), cors);
  const formattedDestination = String(place.formatted ?? routeAddress).slice(0, 500);
  if (storeTextPoint) await shared.savePlace(normalizedDestination, lat, lon, routePrecision);
  if (needsSave && !managerQuote) {
    const { error } = await db.from("clientes_direcciones_entrega").update({
      latitud: lat, longitud: lon, geocodificacion_precision: routePrecision,
      geocodificacion_direccion: formattedDestination, usado_en: new Date().toISOString()
    }).eq("id", deliveryAddress.id).eq("cliente_numero", customer.numero);
    if (error) return reply(503, pending("DESTINATION_CACHE_SAVE_FAILED"), cors);
  }
  const [cache, common] = await Promise.all([
    managerQuote ? Promise.resolve({ error: false, routes: new Map<string, any>() }) : readRouteCache(deliveryAddress.id, origins, lat, lon),
    shared.distances(origins, lat, lon, ROUTE_CACHE_VERSION, routePrecision)
  ]);
  if (cache.error) return reply(503, pending("ROUTE_CACHE_READ_FAILED"), cors);
  const cachedRoutes = cache.routes;
  for (const [id, route] of cachedRoutes) {
    if (route.precision !== routePrecision) cachedRoutes.delete(id);
  }
  const privateHits = cachedRoutes.size;
  const reusedRoutes = [];
  for (const [id, route] of common.found) {
    if (!cachedRoutes.has(id)) {
      cachedRoutes.set(id,route);
      reusedRoutes.push(route);
    }
  }
  const pendingOrigins = [...origins.values()].filter(origin => !cachedRoutes.has(origin.id));
  if (pendingOrigins.length) {
    if (!GEOAPIFY_KEY) return reply(503, pending("GEOAPIFY_API_KEY_NOT_CONFIGURED"), cors);
    const reservation = await db.rpc("ed_reserve_geoapify_credits", { p_credits: pendingOrigins.length });
    if (reservation.error || reservation.data !== true) return reply(429, pending("MAIN_DAILY_ROUTE_BUDGET_EXHAUSTED"), cors);
  }
  const freshRoutes: any[] = [];
  for (const point of pendingOrigins) {
    const routeUrl = new URL("https://api.geoapify.com/v1/routing");
    routeUrl.searchParams.set("waypoints", point.lat + "," + point.lon + "|" + lat + "," + lon);
    routeUrl.searchParams.set("mode", "drive");
    routeUrl.searchParams.set("format", "geojson");
    routeUrl.searchParams.set("apiKey", GEOAPIFY_KEY);
    try {
      const response = await fetch(routeUrl, { signal: AbortSignal.timeout(12000), headers: { "Accept": "application/json" } });
      if (!response.ok) {
        if (managerQuote) managerRouteLog("routing_failure", { status: response.status });
        return reply(502, pending("ROUTING_PROVIDER_ERROR"), cors);
      }
      const body = await response.json();
      const feature = body?.features?.length === 1 ? body.features[0] : null;
      const meters = feature?.properties?.distance, seconds = feature?.properties?.time;
      if (!feature || !["LineString", "MultiLineString"].includes(feature?.geometry?.type) ||
          !Number.isFinite(meters) || meters < 0 || meters > 300000 || !Number.isFinite(seconds) || seconds < 0) {
        if (managerQuote) managerRouteLog("routing_failure", { reason: "ROAD_ROUTE_NOT_AVAILABLE" });
        return reply(200, pending("ROAD_ROUTE_NOT_AVAILABLE"), cors);
      }
      freshRoutes.push({
        originId: point.id, originName: point.name, km: meters / 1000, billableKm: Math.max(3, Math.round(meters / 1000)), durationSeconds: Math.round(seconds),
        provider: "Geoapify", status: routePrecision === "street" ? "approximate" : "verified",
        precision: routePrecision
      });
    } catch {
      if (managerQuote) managerRouteLog("routing_failure", { reason: "ROUTING_UNAVAILABLE" });
      return reply(502, pending("ROUTING_UNAVAILABLE"), cors);
    }
  }
  const personalWrites = managerQuote ? [] : [...reusedRoutes, ...freshRoutes];
  if (personalWrites.length) {
    const cacheRows = personalWrites.map(route => {
      const point = origins.get(route.originId)!;
      return {
        direccion_entrega_id: deliveryAddress.id, punto_salida_id: route.originId,
        origen_latitud: point.lat, origen_longitud: point.lon,
        destino_latitud: lat, destino_longitud: lon,
        distancia_km: route.km, duracion_segundos: route.durationSeconds,
        precision_destino: routePrecision, proveedor: "Geoapify",
        version_ruta: ROUTE_CACHE_VERSION, calculado_en: new Date().toISOString()
      };
    });
    const { error } = await db.from("clientes_direcciones_rutas")
      .upsert(cacheRows, { onConflict: "direccion_entrega_id,punto_salida_id" });
    if (error) return reply(503, pending("ROUTE_CACHE_SAVE_FAILED"), cors);
  }
  const routeByOrigin = new Map<string, any>([...cachedRoutes.entries()]);
  for (const route of freshRoutes) routeByOrigin.set(route.originId, route);
  const routes = [...origins.values()].map(origin => routeByOrigin.get(origin.id)).filter(Boolean);
  if (routes.length !== origins.size) return reply(503, pending("ROUTE_CACHE_INCOMPLETE"), cors);
  const farthest = [...routes].sort((a, b) => b.km - a.km)[0];
  await Promise.all([
    common.save(routeByOrigin)
  ]);
  if (!managerQuote && (personalWrites.length || needsSave)) await db.from("clientes_direcciones_entrega").update({
    distancia_km: farthest.km, punto_salida_id: farthest.originId,
    ruta_version: ROUTE_CACHE_VERSION, calculado_en: new Date().toISOString()
  }).eq("id", deliveryAddress.id).eq("cliente_numero", customer.numero);
  const approximate = routes.some(route => route.precision === "street");
  return reply(200, {
    status: approximate ? "RUTAS_VIALES_APROXIMADAS" : "RUTAS_VIALES_REALES",
    reason: null,
    destination: { lat, lon, formatted: formattedDestination, precision: routePrecision },
    routes: routes.map(r => ({ ...r, productIds: [...(productsByOrigin.get(r.originId) ?? [])] })),
    cache: { reused: privateHits, stored: personalWrites.length }
  }, cors);
});
