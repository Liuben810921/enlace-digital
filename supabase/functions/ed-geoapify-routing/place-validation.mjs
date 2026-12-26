import { gunzipSync } from "node:zlib";
import { Buffer } from "node:buffer";
import encoded from "./havana-map.mjs";
import playa from "./playa-blocks.mjs";

// Load the OSM extract only on the server, once per isolate.
export const havanaMap = JSON.parse(gunzipSync(Buffer.from(encoded, "base64")).toString("utf8"));
export function normalizedPlaceName(value) {
  return String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}
const municipalities = new Map(Object.keys(havanaMap).map(m => [normalizedPlaceName(m), m]));
for (const [key, canonical] of [["habana vieja","La Habana Vieja"], ["habana del este","La Habana del Este"],
  ["10 de octubre","Diez de Octubre"], ["plaza","Plaza de la Revolución"]]) municipalities.set(key, canonical);
export function municipalName(value) {
  return municipalities.get(normalizedPlaceName(value).replace(/^municipio (?:de )?/, "")) || "";
}
function inRing(x, y, ring) {
  let inside = false;
  for (let i=0, j=ring.length-1; i<ring.length; j=i++) {
    const [ax,ay] = ring[i], [bx,by] = ring[j];
    if ((ay>y)!==(by>y) && x < ax+(bx-ax)*(y-ay)/(by-ay)) inside = !inside;
  }
  return inside;
}
export function withinMunicipality(municipality, lat, lon) {
  const area = havanaMap[municipalName(municipality)];
  if (!area || !Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  return area.polygons.some(p => inRing(lon,lat,p[0]) && !p.slice(1).some(hole => inRing(lon,lat,hole)));
}
export function isGeocodedPlaceUsable(place, precision, municipality) {
  const selected = municipalName(municipality);
  if (!withinMunicipality(selected, Number(place?.lat), Number(place?.lon))) return false;
  if (precision === "coordinates") return true;
  if (String(place.country_code).toLowerCase() !== "cu") return false;
  // A point-in-polygon test also covers unnamed barrios and repeated locality names.
  const labels = [place.municipality, place.district, place.state_district, place.county, place.city];
  if (labels.map(municipalName).some(m => m && m !== selected)) return false;
  if (precision === "address") return place.result_type === "building" && Number(place.rank?.confidence) >= 0.6;
  return precision === "street" && ["street","building"].includes(place.result_type) &&
    Number(place.rank?.confidence_street_level) >= 0.75;
}

// Keep these transformations aligned with scripts/build-havana-map.py.
export function streetKey(name) {
  const key = normalizedPlaceName(name).replace(/^(?:calle|calzada|calz|avenida|ave|av|carretera|ctra|cl)\s+/, "")
    .replace(/^(?:de la|del|de) /, "")
    .replace(/^(\d+)(?:ra|ro|da|do|ta|to|ma|mo|na|no|era|er|va|vo)?(?: ?([a-z]))?(?: avenida)?$/, "$1$2");
  return key === "diez de octubre" ? "10 de octubre" : key;
}
// Some streets end in a number (e.g. "Vista Alegre 391"). It is part of the name.
const numberedNames = new Set();
for (const area of Object.values(havanaMap)) {
  for (const key of Object.keys(area.points)) {
    if (!key.includes("/")) continue;
    for (const street of key.split("/")) if (/ \d+[a-z]?$/.test(street)) numberedNames.add(street);
  }
}
export function parseStreet(address) {
  // Protect connectors that belong to the mapped road name itself.
  const main = String(address ?? "").trim().replace(/\s+/g, " ")
    .replace(/\b(jos[ée] de la luz|uni[óo]n|los terminales 2) y (caballero|ahorro|3)\b/gi,"$1~y~$2");
  const house = main.match(/(?:#|\b(?:edificio|edif\.?|nro\.?|n[uú]mero|no\.?|n[º°])\s*#?)\s*(\d+[a-z]?)\b/i);
  const between = main.match(/(?:^|\s|,)(?:entre\b|e\s*\/)\s*(.+?)\s+y\s+([^,;]+)/i)
    || main.match(/(?:^|\s|,)(?:entre\b|e\s*\/)\s*(.+?)\s+e\s+([^,;]+)/i);
  const corner = !between && main.match(/(?:^|\s|,)(?:esq(?:uina)?\.?(?:\s+a)?|esq\/)\s+([^,;]+)/i);
  const end = Math.min(house?.index ?? main.length, between?.index ?? main.length, corner?.index ?? main.length);
  let street = main.slice(0,end).split(/[,;]|\b(?:apto|apartamento|interior(?=\s+\S))\b/i)[0].trim();
  const simple = !between && !corner && street.match(/^(.+?)\s+y\s+(.+)$/i);
  if (simple) street = simple[1];
  // Bare numbers after a named road are common, e.g. "Galiano 123".
  const bare = !house && !numberedNames.has(streetKey(street)) && !street.includes("~y~") && street.match(/^(.+?)\s+(\d+[a-z]?)$/i);
  if (bare && streetKey(bare[1]) && !/^(calle|calzada|ave\.?|av\.?|avenida|calz\.?|ctra\.?|carretera|cl\.?)$/i.test(bare[1])) {
    street = bare[1];
  }
  street = street.replaceAll("~y~"," y ");
  const key = streetKey(street);
  const cross = between ? [between[1],between[2]] : corner ? [corner[1]] : simple ? [simple[2]] : [];
  return {
    key, street: /^(?:\d+[a-z]?|[a-z])$/.test(key) ? "Calle " + key.toUpperCase() : street,
    house: house?.[1]?.toLowerCase() ?? (bare && street === bare[1] ? bare[2].toLowerCase() : ""),
    cross: cross.map(x => streetKey(x.split(/\s+(?:apto\.?|apartamento|interior(?=\s+\S)|edif\.?|#)\s*/i)[0]))
  };
}
const zoneKey = name => normalizedPlaceName(name).replace(/^(?:barrio|reparto|rpto) /,"").replace(/^(?:la|el) /,"");
function lookup(area, key, neighborhood) {
  const hit = area.points[key];
  if (!hit || Array.isArray(hit)) return hit;
  if (!neighborhood) return null;
  const zones = Object.keys(area.zones).filter(z =>
    [z,...area.zones[z]].some(n => zoneKey(n) === zoneKey(neighborhood)));
  return zones.length === 1 ? hit[zones[0]] : null;
}
export function localDestination(destination) {
  const municipality = municipalName(destination.municipality);
  const area = havanaMap[municipality];
  if (!area || (destination.province && destination.province !== "La Habana")) return null;
  const parsed = parseStreet(destination.address);
  let { key, street, cross, house } = parsed;
  // The local Havana road extract uses the full street name while addresses
  // in this part of Diez de Octubre commonly say simply "Cortina".
  if (municipality === "Diez de Octubre" && key === "cortina") key = "jose antonio cortina";
  // This short local alley is not separately named in the road extract.
  // Match only the confirmed Coliseo–Dolores segment as a street-level estimate.
  if (municipality === "Arroyo Naranjo" && key === "callejon san juan" &&
      cross.length === 2 && cross.includes("coliseo") && cross.includes("dolores")) {
    key = "san juan";
    const mapped = area.points["san juan/coliseo/dolores"];
    if (Array.isArray(mapped)) return {lat:23.06670,lon:-82.36141,formatted:"Callejón San Juan entre Coliseo y Dolores, Arroyo Naranjo, La Habana",precision:"street"};
  }
  if (!key || cross.some(x => !x || x === key) || new Set(cross).size !== cross.length) return null;
  const read = k => lookup(area, k, "");
  const addressPoint = house && read(key+"#"+house);
  let block;
  if (cross.length) {
    const id = (cross.length === 1 ? [key, ...cross].sort() : [key, ...cross.slice().sort()]).join("/");
    block = read(id);
    // Keep the newer December Playa extract, except for ambiguous matches.
    if (municipality === "Playa" && playa[id] && (!area.points[id] || Array.isArray(area.points[id]))) {
      block = playa[id].map(x => Math.round(x*1e6));
    }
    if (!block) return null;
  }
  const precise = addressPoint && (!block ||
    Math.hypot((block[0]-addressPoint[0])*.1112, (block[1]-addressPoint[1])*.1024) <= 120);
  const coords = precise ? addressPoint : block;
  if (!coords) return null;
  const [lat,lon] = coords.map(v => v/1e6);
  if (!withinMunicipality(municipality,lat,lon)) return null;
  const suffix = precise ? " #"+house : cross.length === 1 ? " y "+cross[0] : " entre "+cross.join(" y ");
  return {lat, lon, formatted:street+suffix+", "+municipality+", La Habana", precision:precise?"address":"street"};
}


export function stripMunicipalitySuffix(address, municipality) {
  const raw = String(address ?? "").trim();
  const suffix = String(municipality ?? "").trim();
  if (!raw || !suffix) return raw;
  const tail = raw.replace(/[.,;]+\s*$/, "").trimEnd();
  const candidate = tail.slice(-suffix.length);
  const normalize = value => String(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (normalize(candidate) !== normalize(suffix)) return tail;
  const prefix = tail.slice(0, -suffix.length);
  if (!/[\s,]$/.test(prefix)) return tail;
  return prefix.replace(/[\s,.;]+$/, "").trim();
}
