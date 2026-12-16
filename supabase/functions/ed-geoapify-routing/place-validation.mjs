const BOUNDS = { latMin: 22.7, latMax: 23.3, lonMin: -83.0, lonMax: -81.9 };
export function normalizedPlaceName(value) {
  return String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}
const havana = new Set(["havana", "la habana", "ciudad de la habana", "habana"]);
const areas = {
  "diez de octubre": ["vibora", "la vibora", "santos suarez", "lawton", "luyano", "sevillano", "vista alegre", "tamarindo", "jesus del monte", "acosta"],
  playa: ["la ceiba", "almendares", "ampliacion de almendares", "atabey", "buenavista", "cubanacan", "jaimanitas", "miramar", "nautico", "querejeta", "romerillo", "siboney"]
};
const municipalNames = new Set(["playa","marianao","la lisa","plaza de la revolucion","centro habana","la habana vieja","habana vieja","regla","guanabacoa","habana del este","la habana del este","san miguel del padron","diez de octubre","cerro","arroyo naranjo","boyeros","cotorro"]);
function verifiedArea(place, municipality) {
  const selected = normalizedPlaceName(municipality);
  const district = [place.municipality, place.district, place.state_district, place.county, place.city]
    .map(normalizedPlaceName).filter(Boolean);
  if (!selected || (!district.some(x => havana.has(x)) && !havana.has(normalizedPlaceName(place.state)))) return false;
  const explicit = district.filter(x => municipalNames.has(x));
  if (explicit.length) return explicit.every(x => x === selected);
  return [...district, place.suburb, place.neighbourhood, place.neighborhood].map(normalizedPlaceName)
    .some(x => x === selected || areas[selected]?.includes(x));
}

export function isGeocodedPlaceUsable(place, precision, municipality) {
  const lat = Number(place?.lat), lon = Number(place?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < BOUNDS.latMin || lat > BOUNDS.latMax || lon < BOUNDS.lonMin || lon > BOUNDS.lonMax) return false;
  if (precision === "coordinates") return true;
  if (place.country_code !== "cu" || !verifiedArea(place, municipality)) return false;
  if (precision === "address") return place.result_type === "building" && Number(place.rank?.confidence) >= 0.6;
  return precision === "street" && ["street","building"].includes(place.result_type) &&
    Number(place.rank?.confidence_street_level) >= 0.75;
}

export function streetKey(name) {
  return normalizedPlaceName(name).replace(/^(?:calle|calzada|avenida|ave|av|carretera)\s+/, "")
    .replace(/^(\d+)\s+([a-z])$/, "$1$2");
}
export function parseStreet(address) {
  const main = address.trim().replace(/\s+/g, " ");
  const house = main.match(/(?:#|\b(?:edificio|edif\.?|nro\.?|n[uú]mero|no\.?)\s*#?)\s*(\d+[a-z]?)\b/i);
  const between = main.match(/\b(?:entre|e\/)\s*(.+?)\s+y\s+([^,;.]+)/i);
  const at = main.match(/^((?:calle\s+|avenida\s+|ave\.?\s+)?\d+\s*[a-z]?)\s+(?:y|esq(?:uina)?\.?\s+a)\s+((?:(?:calle|avenida|ave\.?)\s+)?\d+\s*[a-z]?)$/i);
  const end = Math.min(house?.index ?? main.length, between?.index ?? main.length);
  const street = (at?.[1] ?? main.slice(0,end)).split(/[,;]|\b(?:apto|apartamento|interior)\b/i)[0].trim();
  const key = streetKey(street);
  return {
    key, street: /^\d+[a-z]?$/.test(key) ? "Calle " + key.toUpperCase() : street,
    house: house?.[1] ?? "",
    cross: between ? [streetKey(between[1]),streetKey(between[2])] : at ? [streetKey(at[2])] : []
  };
}
