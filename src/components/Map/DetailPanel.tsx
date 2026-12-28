'use client';

import { useEffect, useState } from 'react';
import { GeoFeatureProperties } from '@/types/geo';
import type { Criterion } from '@/types/criteria';
import { compositeColor, interpolateColor } from '@/lib/map/colors';
import { compositeScore } from '@/lib/map/composite';
import { CriteriaRadar, buildRadarScores } from '@/components/Charts';
import { X, Loader2 } from 'lucide-react';

interface CommuneData {
  code: string;
  nom: string;
  population: number | null;
  departement: { code: string; nom: string } | null;
  region: { code: string; nom: string } | null;
  criteria: Record<string, {
    value: number;
    score: number;
    rankNational?: number;
    rankDepartement?: number;
  }>;
}

/** Width in pixels on anything wider than a phone (max-w-md). */
export const DETAIL_PANEL_WIDTH = 448;

interface DetailPanelProps {
  feature: GeoFeatureProperties | null;
  onClose: () => void;
  criterionId?: string | null;
  criteria?: Record<string, Criterion> | null;
  /** Weighted mode only: adds the commune's score under these weights. */
  weights?: Record<string, number>;
  /** false leaves the map usable beside the panel, to pick another commune. */
  modal?: boolean;
}

export function DetailPanel({
  feature,
  onClose,
  criterionId,
  criteria,
  weights,
  modal = true,
}: DetailPanelProps) {
  const [communeData, setCommuneData] = useState<CommuneData | null>(null);
  // Tracks which commune code the last fetch settled for, so "loading" can be
  // derived instead of set synchronously at the top of the effect below.
  const [loadedCode, setLoadedCode] = useState<string | null>(null);
  // The commune whose last request broke, which says nothing about whether it exists.
  const [failedCode, setFailedCode] = useState<string | null>(null);

  // Fetch full commune data when a commune is selected
  useEffect(() => {
    if (feature?.level !== 'commune' || !feature.code) return;

    const code = feature.code;
    // Responses can settle out of order. Without this guard, selecting A then B
    // and having A land last overwrites loadedCode with A while B is selected,
    // so `loading` stays true forever and nothing refetches B. Only the request
    // for the currently selected commune is allowed to commit state.
    let cancelled = false;

    fetch(`/api/commune/${code}`)
      .then(res => {
        // 404 is an answer: no such commune. Any other error is not one.
        if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then(data => {
        if (cancelled) return;
        setFailedCode(null);
        if (!data.error) {
          setCommuneData(data);
        }
      })
      .catch(error => {
        if (cancelled) return;
        console.error(error);
        setFailedCode(code);
      })
      .finally(() => {
        if (!cancelled) setLoadedCode(code);
      });

    return () => {
      cancelled = true;
    };
  }, [feature?.code, feature?.level]);

  const loading = feature?.level === 'commune' && !!feature.code && loadedCode !== feature.code;
  // Only trust communeData when it actually matches the currently selected
  // commune — stale data from a previous selection is discarded here instead
  // of via a synchronous setState(null) in the effect above.
  const activeCommuneData =
    feature?.level === 'commune' && communeData?.code === feature.code ? communeData : null;

  // Close on Escape key
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    if (feature) {
      window.addEventListener('keydown', handleEscape);
    }

    return () => {
      window.removeEventListener('keydown', handleEscape);
    };
  }, [feature, onClose]);

  if (!feature) return null;

  const levelLabels = {
    region: 'Région',
    departement: 'Département',
    commune: 'Commune',
  };

  // Build radar scores from fetched data
  // Opened from a link, the commune comes as a code only.
  const missingName = failedCode === feature.code ? 'Profil indisponible' : 'Commune introuvable';
  const name = feature.nom || activeCommuneData?.nom || (loading ? 'Chargement…' : missingName);

  const radarScores = activeCommuneData ? buildRadarScores(activeCommuneData.criteria, criteria ?? undefined) : [];

  const weighted = activeCommuneData && weights
    ? compositeScore(
        Object.fromEntries(Object.entries(activeCommuneData.criteria).map(([id, c]) => [id, c.score])),
        weights
      )
    : null;

  return (
    <>
      {/* Backdrop */}
      {modal && (
        <div
          className="fixed inset-0 bg-black/20 z-40 transition-opacity"
          onClick={onClose}
        />
      )}

      {/* Panel */}
      <div
        className="fixed top-0 right-0 bottom-0 w-full max-w-md bg-background border-l border-border shadow-2xl z-50 overflow-y-auto transform transition-transform duration-300 ease-in-out"
        style={{
          transform: 'translateX(0)',
        }}
      >
        {/* Header */}
        <div className="sticky top-0 bg-background border-b border-border px-6 py-4 flex items-start justify-between">
          <div className="flex-1 min-w-0">
            <h2 className="text-xl font-semibold truncate">{name}</h2>
            <p className="text-sm text-muted-foreground mt-1">
              {levelLabels[feature.level] || feature.level}
              {activeCommuneData?.departement && ` • ${activeCommuneData.departement.nom}`}
              {activeCommuneData?.region && ` • ${activeCommuneData.region.nom}`}
            </p>
          </div>
          <button
            onClick={onClose}
            className="ml-4 p-2 rounded-lg hover:bg-accent transition-colors flex-shrink-0"
            aria-label="Fermer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Content */}
        <div className="px-6 py-4 space-y-6">
          {/* Basic Information */}
          <section>
            <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-3">
              Informations générales
            </h3>
            <div className="space-y-2">
              <DetailRow label="Code INSEE" value={feature.code} mono />
              <DetailRow label="Niveau" value={levelLabels[feature.level] || feature.level} />
              {(activeCommuneData?.population ?? feature.population) !== undefined && (
                <DetailRow
                  label="Population"
                  value={new Intl.NumberFormat('fr-FR').format(
                    Number(activeCommuneData?.population ?? feature.population ?? 0)
                  )}
                />
              )}
            </div>
          </section>

          {weighted && (
            <section>
              <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-3">
                Score pondéré
              </h3>
              {weighted.score === null ? (
                <div className="text-sm text-muted-foreground italic">
                  Aucune donnée pour les critères pondérés.
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex justify-between items-baseline">
                    <span className="text-sm text-muted-foreground">
                      {weighted.presentCount}/{weighted.weightedCount} critères pondérés
                    </span>
                    <span className="text-sm font-semibold">{Math.round(weighted.score)}/100</span>
                  </div>
                  <div className="h-2 bg-muted rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${weighted.score}%`,
                        backgroundColor: compositeColor(weighted.score),
                      }}
                    />
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Radar Chart - All Criteria Overview */}
          {feature.level === 'commune' && (
            <section>
              <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-3">
                Vue d&apos;ensemble des critères
              </h3>
              {loading ? (
                <div className="flex items-center justify-center h-64">
                  <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                </div>
              ) : radarScores.length > 0 ? (
                <CriteriaRadar scores={radarScores} />
              ) : (
                <div className="text-sm text-muted-foreground italic text-center py-8">
                  Aucune donnée de critères disponible pour cette commune.
                </div>
              )}
            </section>
          )}

          {/* Selected Criterion Section */}
          {criterionId && criteria?.[criterionId] && (!loading || feature.criterionValue !== undefined) && (
            <section>
              <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-3">
                {criteria[criterionId].name}
              </h3>
              <CriterionDisplay
                criterion={criteria[criterionId]}
                value={activeCommuneData?.criteria[criterionId]?.value ?? feature.criterionValue as number | undefined}
                score={activeCommuneData?.criteria[criterionId]?.score ?? feature.criterionScore as number | undefined}
                rank={activeCommuneData?.criteria[criterionId]?.rankNational ?? feature.criterionRank as number | undefined}
              />
            </section>
          )}

          {/* All Criteria List */}
          {activeCommuneData && Object.keys(activeCommuneData.criteria).length > 0 && (
            <section>
              <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-3">
                Détail des critères
              </h3>
              <div className="space-y-4">
                {Object.entries(activeCommuneData.criteria).map(([critId, data]) => {
                  const criterion = criteria?.[critId];
                  if (!criterion) return null;

                  const isSelected = critId === criterionId;

                  return (
                    <div
                      key={critId}
                      className={`p-3 rounded-lg border ${
                        isSelected ? 'border-primary bg-primary/5' : 'border-border'
                      }`}
                    >
                      <div className="flex justify-between items-baseline mb-2">
                        <span className="text-sm font-medium">{criterion.name}</span>
                        <span className="text-sm font-semibold">{data.score}/100</span>
                      </div>
                      <div className="h-1.5 bg-muted rounded-full overflow-hidden">
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${data.score}%`,
                            backgroundColor: interpolateColor(data.score, criterion),
                          }}
                        />
                      </div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        {data.value.toLocaleString('fr-FR')} {criterion.unit}
                        {data.rankNational && ` • #${data.rankNational.toLocaleString('fr-FR')} national`}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      </div>
    </>
  );
}

interface DetailRowProps {
  label: string;
  value: string | number;
  mono?: boolean;
}

function DetailRow({ label, value, mono = false }: DetailRowProps) {
  return (
    <div className="flex justify-between items-baseline py-2 border-b border-border/50">
      <span className="text-sm text-muted-foreground">{label}</span>
      <span className={`text-sm font-medium ${mono ? 'font-mono' : ''}`}>
        {value}
      </span>
    </div>
  );
}

interface CriterionDisplayProps {
  criterion: Criterion;
  value?: number;
  score?: number;
  rank?: number;
}

function CriterionDisplay({ criterion, value, score, rank }: CriterionDisplayProps) {
  if (value === undefined && score === undefined) {
    return (
      <div className="text-sm text-muted-foreground italic">
        Données non disponibles pour cette commune.
      </div>
    );
  }

  const barColor = score !== undefined ? interpolateColor(score, criterion) : '#e2e8f0';

  return (
    <div className="space-y-3">
      {/* Raw value */}
      <DetailRow
        label="Valeur"
        value={value !== undefined ? `${value.toLocaleString('fr-FR')} ${criterion.unit}` : 'N/A'}
      />

      {/* Score with color bar */}
      {score !== undefined && (
        <div className="space-y-2">
          <div className="flex justify-between items-baseline">
            <span className="text-sm text-muted-foreground">Score</span>
            <span className="text-sm font-semibold">{score}/100</span>
          </div>
          <div className="h-2 bg-muted rounded-full overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{
                width: `${score}%`,
                backgroundColor: barColor,
              }}
            />
          </div>
          <div className="flex justify-between text-xs text-muted-foreground">
            <span>{criterion.higherIsBetter ? 'Moins favorable' : 'Plus favorable'}</span>
            <span>{criterion.higherIsBetter ? 'Plus favorable' : 'Moins favorable'}</span>
          </div>
        </div>
      )}

      {/* National rank */}
      {rank !== undefined && (
        <DetailRow
          label="Classement national"
          value={`#${rank.toLocaleString('fr-FR')}`}
        />
      )}

      {/* Source */}
      <div className="pt-2 border-t border-border/50">
        <span className="text-xs text-muted-foreground">
          Source: {criterion.source} • Mis à jour: {criterion.lastUpdated}
        </span>
      </div>
    </div>
  );
}
