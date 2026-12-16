"""Rebuild the numbered street index from a Geofabrik Cuba OSM PBF.

python -m pip install osmium shapely
python build-playa-blocks.py cuba.osm.pbf YYYY-MM-DD > supabase/functions/ed-geoapify-routing/playa-blocks.mjs
"""
import collections
import datetime
import json
import math
import re
import sys

import osmium
import shapely

source, date = sys.argv[1:]
date = datetime.date.fromisoformat(date)
areas = (osmium.FileProcessor(source)
         .with_areas(osmium.filter.TagFilter(("boundary", "administrative")))
         .with_filter(osmium.filter.EntityFilter(osmium.osm.AREA)))
factory = osmium.geom.WKBFactory()
for area in areas:
    if area.from_way() or area.orig_id() != 5489827 or area.tags.get("name") != "Playa":
        continue
    boundary = shapely.from_wkb(bytes.fromhex(factory.create_multipolygon(area)))
    shapely.prepare(boundary)
    break
else:
    raise ValueError("Playa municipality boundary not found")

streets = collections.defaultdict(lambda: collections.defaultdict(set))
at = collections.defaultdict(set)
coords = {}
ways = (osmium.FileProcessor(source).with_locations()
        .with_filter(osmium.filter.EntityFilter(osmium.osm.WAY))
        .with_filter(osmium.filter.KeyFilter("highway")))
for way in ways:
    if way.tags.get("highway") not in ("residential", "tertiary", "secondary", "primary", "unclassified", "living_street", "trunk"):
        continue
    m = re.fullmatch(r"(?:(?:Calle|Avenida) )?(\d+)(?:ra|ta|ma|na|da)?\s*([a-z]?)(?: Avenida)?", way.tags.get("name", ""), re.I)
    if not m:
        continue
    street = m[1] + m[2].lower()
    prev = None
    for node in way.nodes:
        if not node.location.valid() or not shapely.contains_xy(boundary, node.lon, node.lat):
            prev = None
            continue
        key = node.ref
        at[key].add(street)
        coords[key] = (node.lat, node.lon)
        if prev is not None:
            streets[street][prev].add(key)
            streets[street][key].add(prev)
        prev = key

def distance(p, q):
    return math.hypot((p[0]-q[0])*111200, (p[1]-q[1])*102400)

# Trace connected road geometry. Never bridge two disconnected segments
# just because they carry the same name, or follow a fork.
hits = collections.defaultdict(list)
for street, edges in streets.items():
    for start, neighbors in edges.items():
        for cross in at[start] - {street}:
            hits["/".join(sorted((street, cross)))].append(coords[start])
            for first in neighbors:
                path = [start, first]
                lengths = [distance(coords[start], coords[first])]
                while sum(lengths) <= 320:
                    end = path[-1]
                    others = at[end] - {street}
                    if others:
                        if cross not in others and sum(lengths) >= 25:
                            # Halfway along the polyline, not its bounding box.
                            left = sum(lengths) / 2
                            for j, length in enumerate(lengths):
                                if left <= length and length > 0:
                                    p, q = coords[path[j]], coords[path[j+1]]
                                    mid = tuple(a + (b-a)*left/length for a, b in zip(p, q))
                                    for other in others:
                                        hits["/".join([street]+sorted((cross, other)))].append(mid)
                                    break
                                left -= length
                        break
                    onward = edges[end] - {path[-2]}
                    if len(onward) != 1 or next(iter(onward)) in path:
                        break
                    nxt = next(iter(onward))
                    lengths.append(distance(coords[end], coords[nxt]))
                    path.append(nxt)

print(f"""// Numbered intersections and block midpoints in Playa. Generated {date} data.
// © OpenStreetMap contributors, ODbL 1.0 https://opendatacommons.org/licenses/odbl/1-0/
// https://download.geofabrik.de/central-america/cuba.html | scripts/build-playa-blocks.py
export default {{""")
for key, points in sorted(hits.items()):
    # Ignore ambiguous matches. Allow the two sides of a divided avenue.
    points = sorted(set(points))
    if any(distance(a, b) > 45 for a in points for b in points):
        continue
    p = points[len(points)//2]
    print(f'{json.dumps(key)}:[{p[0]:.6f},{p[1]:.6f}],')
print("};")
