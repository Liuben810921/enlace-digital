"""Build the Havana delivery index locally from a Geofabrik Cuba PBF.

Requires GDAL >=3.10 with Python bindings, GEOS and the OSM driver.
Run in the repo root: /usr/bin/python3 scripts/build-havana-map.py cuba-261114.osm.pbf
The source file stays local. Only geometry, road keys and locality names are exported.
"""
import base64
import collections
import gzip
import hashlib
import itertools
import json
import math
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unicodedata
from osgeo import ogr

ogr.UseExceptions()
out = Path("supabase/functions/ed-geoapify-routing")
source = Path(sys.argv[1])
digest = hashlib.sha256(source.read_bytes()).hexdigest()
temp = tempfile.TemporaryDirectory()
work = Path(temp.name)
layers = {
    "areas": ("multipolygons", "boundary='administrative' or place is not null"),
    "places": ("points", "place is not null or other_tags like '%addr:street%'"),
    "roads": ("lines", "highway is not null and name is not null"),
    "addresses": ("multipolygons", "other_tags like '%addr:street%' and other_tags like '%addr:housenumber%'")
}
for name, (layer, where) in layers.items():
    subprocess.run(["ogr2ogr", "-q", "-f", "GeoJSONSeq", str(work / (name+".jsonl")), str(source), layer,
                    "-where", where, "-oo", "TAGS_FORMAT=JSON", "-spat", "-83", "22.7", "-81.9", "23.3",
                    "-lco", "COORDINATE_PRECISION=7"], check=True)

def features(layer):
    with (work / (layer+".jsonl")).open() as stream:
        for obj in map(json.loads, stream):
            yield obj["properties"], obj["geometry"]

def norm(s):
    return re.sub("[^a-z0-9]+", " ", unicodedata.normalize("NFD", s.lower())
                  .encode("ascii", "ignore").decode()).strip()

def road(s):
    s = re.sub(r"^(?:calle|calzada|calz|avenida|ave|av|carretera|ctra|cl)\s+", "", norm(s))
    s = re.sub(r"^(?:de la|del|de) ", "", s)
    s = re.sub(r"^(\d+)(?:ra|ro|da|do|ta|to|ma|mo|na|no|era|er|va|vo)?(?: ?([a-z]))?(?: avenida)?$", r"\1\2", s)
    if s == "diez de octubre":
        s = "10 de octubre"
    return re.sub(r"^(\d+) ([a-z])$", r"\1\2", s)

def names(p):
    labels = [p["name"]]
    for k in ("alt_name", "short_name", "official_name", "old_name", "loc_name"):
        labels.extend(p.get("other_tags", {}).get(k, "").split(";"))
    return {road(s) for label in labels for s in re.split(r"[();]", label) if road(s)}

def shape(g):
    return ogr.CreateGeometryFromJson(json.dumps(g))

def xy(g):
    if g["type"] == "Point":
        return tuple(g["coordinates"])
    pt = shape(g).PointOnSurface()
    return pt.GetX(), pt.GetY()

def point(coord):
    pt = ogr.Geometry(ogr.wkbPoint)
    pt.AddPoint_2D(*coord)
    return pt

class Boundary:
    def __init__(self, g):
        self.geom = shape(g)
        if not self.geom.IsValid():
            raise ValueError("Invalid OSM polygon")
        self.test = self.geom.CreatePreparedGeometry()
        self.left, self.right, self.bottom, self.top = self.geom.GetEnvelope()

    def contains(self, coord):
        x, y = coord
        return (self.left <= x <= self.right and self.bottom <= y <= self.top
                and self.test.Contains(point(coord)))

city = {}
bounds = {}
councils = collections.defaultdict(list)
places = collections.defaultdict(dict)
for p,g in features("areas"):
    if p.get("osm_id") not in {str(i) for i in [*range(5489817, 5489831), 5501389]}:
        continue
    assert p["admin_level"] == "6" and g["type"] == "MultiPolygon"
    m = "La Habana del Este" if p["name"] == "Habana del Este" else p["name"]
    bounds[m] = Boundary(g)
    city[m] = {"polygons": g["coordinates"], "zones": {}, "places": [], "points": {}}
assert len(city) == 15

def district(coord):
    return next((m for m,b in bounds.items() if b.contains(coord)), None)

def add_place(m, label):
    label = {"Elécrico":"Eléctrico", "Latinoaméricano":"Latinoamericano", "Altunas de San Miguel":"Alturas de San Miguel"}.get(label, label)
    if label and norm(label) != norm(m) and len(label) < 100:
        places[m].setdefault(norm(label), label.strip())

for p,g in features("areas"):
    if not p.get("name") or (p.get("admin_level") != "9" and p.get("place") not in
            {"suburb","village","neighbourhood","town","hamlet","quarter","locality"}):
        continue
    m = district(xy(g))
    if not m:
        continue
    label = p["name"]
    add_place(m, label)
    if p.get("admin_level") == "9":
        councils[m].append((label, Boundary(g)))
        for part in re.split(r" [–-] ", label):
            add_place(m, part)

def zones(m, coord):
    return [name for name,b in councils[m] if b.contains(coord)]

def distance(a, b):
    return math.hypot((a[0]-b[0])*102400, (a[1]-b[1])*111200)

def encode(pt):
    return [round(pt[1]*1e6), round(pt[0]*1e6)]

hits = collections.defaultdict(set)
for p,g in itertools.chain(features("places"), features("addresses")):
    coord = xy(g)
    m = district(coord)
    if not m:
        continue
    tags = p.get("other_tags", {})
    if p.get("place") in {"neighbourhood","suburb","town","village","quarter","locality","hamlet"}:
        for name in [p.get("name"), tags.get("name:es")]:
            add_place(m, name)
            if name:
                for z in zones(m, coord):
                    city[m]["zones"].setdefault(z, []).append(name)
    house = norm(tags.get("addr:housenumber", ""))
    key = road(tags.get("addr:street", ""))
    if key and re.fullmatch(r"\d{1,6}[a-z]?", house) and not re.search(r"\b(?:entre\b|e/|esq\b)",tags.get("addr:street",""),re.I):
        hits[m, key+"#"+house].add(coord)

# Links must meet at actual OSM vertices on the same layer. No line crossings,
# extrapolation to the centre of a district, or joining disconnected roads.
graph = collections.defaultdict(lambda: collections.defaultdict(set))
at = collections.defaultdict(set)
lookup = {}
for p,g in features("roads"):
    if p["highway"] not in {"residential","living_street","pedestrian","tertiary","secondary",
                            "primary","trunk","unclassified","service"}:
        continue
    labels = names(p)
    tags = p.get("other_tags", {})
    level = tags.get("layer","0")
    prev = None
    for c in g["coordinates"]:
        pt = tuple(c)
        if pt not in lookup:
            lookup[pt] = district(pt)
        m = lookup[pt]
        if not m:
            prev = None
            continue
        v = (pt, level)
        at[v].update(labels)
        if prev and prev != v and lookup[prev[0]] == m:
            for name in labels:
                graph[m,name][prev].add(v)
                graph[m,name][v].add(prev)
        prev = v

def half(path, total):
    remaining = total/2
    for a,b in itertools.pairwise(path):
        length = distance(a[0], b[0])
        if 0 < length and remaining <= length:
            return tuple(u + (v-u)*remaining/length for u,v in zip(a[0], b[0]))
        remaining -= length
    raise ValueError("empty path")

def others(m, v, name, adj):
    # Two spellings of the same road are not an intersection.
    return {alt for alt in at[v] if alt != name and not (graph[m,alt][v] & adj[v])}

for (m,name),adj in list(graph.items()):
    for start,neighbors in adj.items():
        crosses = others(m,start,name,adj)
        if not crosses:
            continue
        for cross in crosses:
            hits[m, "/".join(sorted([name,cross]))].add(start[0])
        for first in neighbors:
            path = [start,first]
            total = distance(start[0],first[0])
            while total <= 400:
                v = path[-1]
                next_cross = others(m,v,name,adj)
                if next_cross:
                    if total >= 25:
                        mid = half(path,total)
                        if bounds[m].contains(mid):
                            for a,b in itertools.product(crosses,next_cross):
                                if a != b:
                                    hits[m, name+"/"+"/".join(sorted([a,b]))].add(mid)
                    break
                onward = adj[v] - {path[-2]}
                if len(onward) != 1 or next(iter(onward)) in path:
                    break
                nxt = next(iter(onward))
                total += distance(v[0],nxt[0])
                path.append(nxt)

def unique(coords, limit):
    data = sorted(coords)
    if any(distance(a,b) > limit for a,b in itertools.combinations(data,2)):
        return None
    return encode(data[len(data)//2])

for (m,key),coords in sorted(hits.items()):
    # Discard free-form descriptions accidentally entered as the OSM street tag.
    if "#" in key and (m, key.split("#")[0]) not in graph:
        continue
    tolerance = 20 if "#" in key else 45
    pt = unique(coords,tolerance)
    if pt:
        city[m]["points"][key] = pt
    else:
        # A repeated intersection is eligible only inside an unambiguous council.
        groups = collections.defaultdict(set)
        for c in coords:
            for zone in zones(m,c):
                groups[zone].add(c)
        city[m]["points"][key] = {z: unique(group,tolerance) for z,group in sorted(groups.items())
                                   if unique(group,tolerance)}

for m,data in city.items():
    for name,b in councils[m]:
        data["zones"][name] = sorted(set(re.split(r" [–-] ", name) + data["zones"].get(name, [])))
    data["places"] = sorted(places[m].values(), key=norm)
    keys = [k for k,v in data["points"].items() if v]
    print(m, len(data["places"]), len(councils[m]), sum(k.count("/")==1 for k in keys),
          sum(k.count("/")==2 for k in keys), sum("#" in k for k in keys))
    assert len(keys) > 0

raw = json.dumps(city, ensure_ascii=False, separators=(",",":"),sort_keys=True).encode()
encoded = base64.b64encode(gzip.compress(raw, compresslevel=9, mtime=0)).decode()
header = f"""// Generated by scripts/build-havana-map.py from {source.name} (SHA-256 {digest}).
// © OpenStreetMap contributors, ODbL 1.0 https://www.openstreetmap.org/copyright
// Geofabrik https://download.geofabrik.de/central-america/cuba.html
"""
(out/"havana-map.mjs").write_text(header+'export default "'+encoded+'";\n')
