import blocks from "./playa-blocks.mjs";
import { isGeocodedPlaceUsable, normalizedPlaceName, parseStreet, streetKey } from "./place-validation.mjs";

export function blockLocation(destination) {
  if (normalizedPlaceName(destination.municipality) !== "playa") return null;
  const { key, street, cross } = parseStreet(destination.address);
  if (!cross.length || ![key, ...cross].every(x => /^\d+[a-z]?$/.test(x))) return null;
  const lookup = cross.length === 1 ? [key, cross[0]].sort() : [key, ...cross.slice().sort()];
  const point = blocks[lookup.join("/")];
  if (!point) return null;
  const [lat, lon] = point;
  const label = cross.length === 1 ? " y " + cross[0] : " entre " + cross.join(" y ");
  return {lat, lon, formatted: street + label + ", Playa, La Habana", precision: "street"};
}

function queries(destination, parsed) {
  const {municipality, neighborhood, address} = destination;
  const {street, house} = parsed;
  const text = (...parts) => [...parts.filter(Boolean), "La Habana", "Cuba"].join(", ");
  const list = [];
  if (house && street) list.push({street, housenumber:house, city:"Havana", state:"La Habana", country:"Cuba"});
  list.push({text:text(address, neighborhood, municipality)});
  if (street) {
    list.push({text:text(street, neighborhood, municipality), type:"street"});
    list.push({text:text(street, municipality), type:"street"});
    list.push({text:text(street), type:"street"});
  }
  const seen = new Set();
  return list.filter(q => {
    const k = JSON.stringify(q);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function streetMatches(key, place) {
  const actual = streetKey(place.street || (place.result_type === "street" ? place.name || place.address_line1 : ""));
  if (!key || !actual) return false;
  if (key === actual) return true;
  // An abbreviated local name may omit given names (e.g. a surname only).
  return key.length >= 5 && !/\d/.test(key) && actual.endsWith(" " + key);
}

// Two requests at a time. Four searches plus one autocomplete and a single
// transient retry fit inside the existing eight-credit geocoding reservation.
export async function geocode(destination, apiKey, fetcher = fetch) {
  const parsed = parseStreet(destination.address);
  const searches = queries(destination, parsed);
  const jobs = searches.map(params => ({path:"search", params}));
  if (parsed.street) {
    jobs.push({path:"autocomplete", params: {text:[parsed.street, destination.municipality, "La Habana", "Cuba"].join(", "), type:"street"}});
  }
  const deadline = Date.now() + 14500;
  let retry = null, unavailable = false, providerError = false, blocked = false;
  const attempt = async job => {
    const url = new URL("https://api.geoapify.com/v1/geocode/" + job.path);
    url.search = new URLSearchParams({...job.params, filter:"rect:-83,22.7,-81.9,23.3|countrycode:cu", format:"json", limit:"5", apiKey}).toString();
    try {
      const response = await fetcher(url, {signal: AbortSignal.timeout(Math.max(1, Math.min(4500, deadline-Date.now()))), headers: {Accept:"application/json"}});
      if (!response.ok) {
        if ([401,403,429].includes(response.status)) blocked = true;
        if (response.status < 500 && response.status !== 408) { providerError = true; return []; }
        throw Error("transient");
      }
      const body = await response.json();
      if (!Array.isArray(body?.results)) throw Error("invalid response");
      return body.results;
    } catch {
      unavailable = true;
      retry ??= job;
      return [];
    }
  };
  let approximate = null;
  let retried = false;
  while (!blocked && (jobs.length || (retry && !retried))) {
    if (Date.now() >= deadline) { unavailable = true; break; }
    if (!jobs.length) { jobs.push(retry); retried = true; }
    const batches = await Promise.all(jobs.splice(0, 2).map(attempt));
    for (const candidate of batches.flat()) {
      if (!candidate || !streetMatches(parsed.key, candidate)) continue;
      if (isGeocodedPlaceUsable(candidate, "address", destination.municipality) &&
          (!parsed.house || normalizedPlaceName(candidate.housenumber) === normalizedPlaceName(parsed.house))) {
        return {place:candidate, precision:"address"};
      }
      if (candidate.result_type === "street" && isGeocodedPlaceUsable(candidate, "street", destination.municipality) &&
          (!approximate || Number(candidate.rank.confidence_street_level) > Number(approximate.rank.confidence_street_level))) {
        approximate = candidate;
      }
    }
    if (approximate && (!parsed.house || jobs.every(job => job.params.type === "street"))) break;
  }
  if (approximate) return {place:approximate, precision:"street"};
  return {reason: blocked ? "GEOCODING_PROVIDER_ERROR" : unavailable ? "GEOCODING_UNAVAILABLE" :
    providerError ? "GEOCODING_PROVIDER_ERROR" : "DESTINATION_NOT_CONFIRMED_IN_HAVANA"};
}
