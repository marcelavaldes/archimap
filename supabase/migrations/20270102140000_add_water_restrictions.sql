-- How often watering is severely restricted, for choosing a place where a garden
-- or a field can count on water.
--
-- Created disabled: a criterion without data still appears in the sidebar and
-- renders no colour. Enable it after its first ingest.

INSERT INTO criteria (id, name, name_en, category, description, unit, source, last_updated, higher_is_better, color_scale_low, color_scale_mid, color_scale_high, enabled, display_order, ingestion_type, api_config) VALUES
  ('waterRestrictions', 'Restrictions d''eau sévères', 'Severe Water Restrictions', 'climate',
   'Nombre de jours par an en alerte renforcée ou en crise sécheresse (eaux de surface ou souterraines), en moyenne sur les cinq dernières années. L''arrosage y est au mieux interdit en journée', 'jours/an', 'VigiEau, ministère de la Transition écologique',
   '2027-01-02', false, '#22c55e', '#eab308', '#dc2626', false, 15, 'manual', NULL)
ON CONFLICT (id) DO NOTHING;
