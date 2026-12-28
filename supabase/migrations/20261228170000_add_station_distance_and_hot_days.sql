-- Two criteria for choosing where to live: how far the nearest railway station is,
-- and how many days of the summer reach 30 °C.
--
-- Created disabled: a criterion without data still appears in the sidebar and
-- renders no colour. Enable each one after its first ingest.

INSERT INTO criteria (id, name, name_en, category, description, unit, source, last_updated, higher_is_better, color_scale_low, color_scale_mid, color_scale_high, enabled, display_order, ingestion_type, api_config) VALUES
  ('hotDays', 'Jours à 30 °C ou plus', 'Hot Days', 'climate',
   'Nombre de jours par été (juin à août) où il fait 30 °C ou plus, en moyenne sur les cinq derniers étés', 'jours/été', 'Météo France, IGN',
   '2026-12-28', false, '#22c55e', '#eab308', '#dc2626', false, 13, 'manual', NULL),

  ('stationDistance', 'Gare la plus proche', 'Nearest Station', 'services',
   'Distance à vol d''oiseau entre la mairie et la gare de voyageurs la plus proche', 'km', 'SNCF Gares & Connexions',
   '2026-12-28', false, '#22c55e', '#eab308', '#dc2626', false, 14, 'api',
   '{"description": "SNCF Gares & Connexions, transport.data.gouv.fr"}')
ON CONFLICT (id) DO NOTHING;
