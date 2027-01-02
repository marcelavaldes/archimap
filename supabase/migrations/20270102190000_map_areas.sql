-- The areas the map offers, editable from /admin/areas instead of written in the code.
--
-- An area is a selection: INSEE employment zones, whole départements, and single
-- communes added or left out. Nothing is copied into it, so it follows the
-- geography when that is refreshed, and no data has to be loaded for a new one:
-- every commune of France is scored already.
--
-- The zones themselves are loaded by db/load-zones.ts. Until then an area made of
-- zones holds no commune, and the map does not offer it.

SET search_path TO public, extensions;

-- ============================================
-- INSEE employment zones (zones d'emploi 2020)
-- ============================================
CREATE TABLE employment_zones (
  code VARCHAR(4) PRIMARY KEY,
  nom VARCHAR(200) NOT NULL,
  neighbours TEXT[] NOT NULL DEFAULT '{}', -- codes of the zones it touches
  geometry GEOMETRY(MultiPolygon, 4326) NOT NULL
);

CREATE TABLE commune_employment_zones (
  commune_code VARCHAR(5) PRIMARY KEY REFERENCES communes(code) ON DELETE CASCADE,
  zone_code VARCHAR(4) NOT NULL REFERENCES employment_zones(code) ON DELETE CASCADE
);
CREATE INDEX idx_commune_employment_zones_zone ON commune_employment_zones(zone_code);

-- ============================================
-- Areas
-- ============================================
CREATE TABLE map_areas (
  id TEXT PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9-]{0,39}$'), -- in the address, as ?zone=<id>
  label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 40),
  position INTEGER NOT NULL DEFAULT 0, -- the first enabled one is the default
  enabled BOOLEAN NOT NULL DEFAULT true,
  zones TEXT[] NOT NULL DEFAULT '{}',
  departements TEXT[] NOT NULL DEFAULT '{}',
  added_communes TEXT[] NOT NULL DEFAULT '{}',
  excluded_communes TEXT[] NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Same model as 20260826120000_enable_rls.sql: anyone may read, only the service
-- role may write. A disabled area is a draft, so the public does not see it.
ALTER TABLE employment_zones ENABLE ROW LEVEL SECURITY;
CREATE POLICY "employment_zones_public_read" ON employment_zones
  FOR SELECT TO anon, authenticated USING (true);
ALTER TABLE commune_employment_zones ENABLE ROW LEVEL SECURITY;
CREATE POLICY "commune_employment_zones_public_read" ON commune_employment_zones
  FOR SELECT TO anon, authenticated USING (true);
ALTER TABLE map_areas ENABLE ROW LEVEL SECURITY;
CREATE POLICY "map_areas_public_read" ON map_areas
  FOR SELECT TO anon, authenticated USING (enabled);

-- ============================================
-- Functions. All SECURITY INVOKER: the policies above apply to the caller.
-- ============================================

-- The communes of a selection. An exclusion wins over everything else.
CREATE FUNCTION select_communes(p_zones TEXT[], p_departements TEXT[], p_added TEXT[], p_excluded TEXT[])
RETURNS SETOF VARCHAR
LANGUAGE sql STABLE
SET search_path = public, extensions
AS $$
  SELECT c.code FROM (
    SELECT z.commune_code AS code FROM commune_employment_zones z WHERE z.zone_code = ANY (p_zones)
    UNION
    SELECT d.code FROM communes d WHERE d.code_departement = ANY (p_departements)
    UNION
    SELECT a.code FROM communes a WHERE a.code = ANY (p_added)
  ) c
  WHERE c.code <> ALL (p_excluded);
$$;

-- Every area the caller may see, in order, with what the map needs to draw it.
CREATE FUNCTION get_map_areas(p_commune TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = public, extensions
AS $$
  SELECT COALESCE(jsonb_agg(to_jsonb(a) || s.summary ORDER BY a.position, a.id), '[]'::jsonb)
  FROM map_areas a
  CROSS JOIN LATERAL (
    SELECT jsonb_build_object(
      'communes', count(*),
      'population', COALESCE(sum(c.population), 0),
      'holds_commune', COALESCE(bool_or(c.code = p_commune), false),
      'bounds', CASE WHEN count(*) = 0 THEN NULL ELSE jsonb_build_array(
        ST_XMin(ST_Extent(c.geometry)), ST_YMin(ST_Extent(c.geometry)),
        ST_XMax(ST_Extent(c.geometry)), ST_YMax(ST_Extent(c.geometry))) END
    ) AS summary
    FROM select_communes(a.zones, a.departements, a.added_communes, a.excluded_communes) s(code)
    JOIN communes c ON c.code = s.code
  ) s;
$$;

-- The outlines of a selection, same feature shape as get_geojson_by_level.
CREATE FUNCTION get_selection_geojson(p_zones TEXT[], p_departements TEXT[], p_added TEXT[], p_excluded TEXT[])
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = public, extensions
AS $$
  SELECT jsonb_build_object(
    'type', 'FeatureCollection',
    'features', COALESCE(jsonb_agg(jsonb_build_object(
      'type', 'Feature',
      'id', c.code,
      'properties', jsonb_build_object(
        'code', c.code, 'nom', c.nom, 'code_departement', c.code_departement,
        'code_region', c.code_region, 'population', c.population, 'level', 'commune'),
      'geometry', ST_AsGeoJSON(c.geometry)::jsonb
    )), '[]'::jsonb))
  FROM select_communes(p_zones, p_departements, p_added, p_excluded) s(code)
  JOIN communes c ON c.code = s.code;
$$;

CREATE FUNCTION get_area_geojson(p_area TEXT)
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = public, extensions
AS $$
  SELECT get_selection_geojson(a.zones, a.departements, a.added_communes, a.excluded_communes)
  FROM map_areas a WHERE a.id = p_area;
$$;

-- { commune: { criterion: score } }. One JSON value, so the row cap of PostgREST
-- does not apply and there is nothing to page through.
CREATE FUNCTION get_area_scores(p_area TEXT, p_criteria TEXT[])
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = public, extensions
AS $$
  SELECT COALESCE(jsonb_object_agg(per.commune_code, per.scores), '{}'::jsonb)
  FROM (
    SELECT v.commune_code, jsonb_object_agg(v.criterion_id, v.score) AS scores
    FROM map_areas a
    CROSS JOIN LATERAL select_communes(a.zones, a.departements, a.added_communes, a.excluded_communes) s(code)
    JOIN criterion_values v ON v.commune_code = s.code
    WHERE a.id = p_area AND v.criterion_id = ANY (p_criteria)
    GROUP BY v.commune_code
  ) per;
$$;

-- The zones to pick from, simplified: this is a backdrop to click on.
CREATE FUNCTION get_employment_zones_geojson()
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = public, extensions
AS $$
  SELECT jsonb_build_object(
    'type', 'FeatureCollection',
    'features', COALESCE(jsonb_agg(jsonb_build_object(
      'type', 'Feature',
      'id', z.code,
      'properties', jsonb_build_object('code', z.code, 'nom', z.nom, 'neighbours', z.neighbours, 'communes', n.communes),
      'geometry', ST_AsGeoJSON(ST_SimplifyPreserveTopology(z.geometry, 0.003), 4)::jsonb
    ) ORDER BY z.nom), '[]'::jsonb))
  FROM employment_zones z
  JOIN (SELECT zone_code, count(*) AS communes FROM commune_employment_zones GROUP BY zone_code) n
    ON n.zone_code = z.code;
$$;

-- ============================================
-- The first areas
-- ============================================
-- Limoges and Mazamet: the employment zone of the town and every zone it touches.
-- Pyrénées: the zones along the mountains, without the coastal ones (Bayonne,
-- Perpignan, Narbonne).
INSERT INTO map_areas (id, label, position, zones, departements) VALUES
  ('loire', 'Loire', 1, '{}', '{42}'),
  -- Castres-Mazamet, then Albi, Béziers, Carcassonne-Limoux, Millau, Narbonne, Toulouse
  ('mazamet', 'Mazamet', 2, '{7610,7602,7606,7608,7614,7617,7625}', '{}'),
  -- Limoges, then Brive-la-Gaillarde, Guéret, Périgueux, Saint-Junien, Tulle
  ('limoges', 'Limoges', 3, '{7517,7507,7511,7523,7527,7531}', '{}'),
  -- Oloron-Sainte-Marie, Pau, Tarbes-Lourdes, Saint-Gaudens, Foix-Pamiers, Carcassonne-Limoux
  ('pyrenees', 'Pyrénées', 4, '{7521,7522,7624,7622,7612,7608}', '{}')
ON CONFLICT (id) DO NOTHING;

NOTIFY pgrst, 'reload schema';
