'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { adminFetch, errorMessage } from '@/lib/admin/client';
import {
  EMPTY_SELECTION, addNeighbours, toggleCommune, toggleDepartement, toggleZone,
  type AreaRow, type AreaSelection,
} from '@/lib/admin/areas';
import { ErrorPanel } from '../_components/ErrorPanel';
import { AreaMap, type PickLevel } from './AreaMap';

/** The area being edited. `id` is null until a new one is saved. */
interface Draft {
  id: string | null;
  label: string;
  enabled: boolean;
  selection: AreaSelection;
}

const LEVELS: { id: PickLevel; label: string }[] = [
  { id: 'zones', label: 'Zones d’emploi' },
  { id: 'departements', label: 'Départements' },
  { id: 'communes', label: 'Communes' },
];
const NO_COMMUNES: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
const NEW: Draft = { id: null, label: '', enabled: true, selection: EMPTY_SELECTION };

const draftOf = ({ id, label, enabled, zones, departements, added_communes, excluded_communes }: AreaRow): Draft => ({
  id, label, enabled, selection: { zones, departements, added_communes, excluded_communes },
});
const isEmpty = (s: AreaSelection) => !s.zones.length && !s.departements.length && !s.added_communes.length;
const number = (n: number) => n.toLocaleString('fr-FR');

export default function AreasPage() {
  const [areas, setAreas] = useState<AreaRow[] | null>(null);
  const [zones, setZones] = useState<GeoJSON.FeatureCollection | null>(null);
  const [loadError, setLoadError] = useState('');
  const [draft, setDraft] = useState<Draft>(NEW);
  const [isDirty, setIsDirty] = useState(false);
  const [level, setLevel] = useState<PickLevel>('zones');
  const [held, setHeld] = useState(NO_COMMUNES);
  const [names, setNames] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  /** The selection that `held` and `problem` describe. */
  const [counted, setCounted] = useState<AreaSelection | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const open = useCallback((next: Draft) => {
    setDraft(next);
    setIsDirty(false);
  }, []);

  const load = useCallback(async () => {
    setLoadError('');
    try {
      const [list, outlines] = await Promise.all([
        adminFetch<AreaRow[]>('/api/admin/areas'),
        adminFetch<GeoJSON.FeatureCollection>('/api/admin/areas/zones'),
      ]);
      setAreas(list);
      setZones(outlines);
      if (list[0]) open(draftOf(list[0]));
    } catch (e) {
      setLoadError(errorMessage(e));
    }
  }, [open]);
  useEffect(() => {
    queueMicrotask(load);
  }, [load]);

  // Unsaved work is lost on leaving: let the browser ask.
  useEffect(() => {
    if (!isDirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [isDirty]);

  // The database says what the selection holds; the page never guesses.
  const { selection } = draft;
  const isCounting = counted !== selection; // from the click on, not from the request
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      if (isEmpty(selection)) {
        setHeld(NO_COMMUNES);
        setProblem(null);
        setCounted(selection);
        return;
      }
      try {
        const preview = await adminFetch<{
          problem: string | null; communes: GeoJSON.FeatureCollection | null; names: Record<string, string>;
        }>(
          '/api/admin/areas/preview',
          { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(selection) }
        );
        if (cancelled) return;
        setHeld(preview.communes ?? NO_COMMUNES);
        setNames(preview.names);
        setProblem(preview.problem);
      } catch (e) {
        if (!cancelled) setProblem(errorMessage(e));
      } finally {
        if (!cancelled) setCounted(selection);
      }
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [selection]);

  const zoneInfo = useMemo(
    () => new Map((zones?.features ?? []).map((f) => [
      String(f.properties?.code),
      { nom: String(f.properties?.nom), neighbours: (f.properties?.neighbours ?? []) as string[] },
    ])),
    [zones]
  );
  const zonesByName = useMemo(() => new Map([...zoneInfo].map(([code, z]) => [z.nom, code])), [zoneInfo]);
  const heldCodes = useMemo(() => new Set(held.features.map((f) => String(f.properties?.code))), [held]);
  const population = held.features.reduce((sum, f) => sum + Number(f.properties?.population ?? 0), 0);

  const change = (next: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...next }));
    setIsDirty(true);
    setMessage(null);
  };
  const select = (update: (s: AreaSelection) => AreaSelection) => change({ selection: update(selection) });

  const pick = (picked: PickLevel, code: string) => {
    if (isBusy) return; // the answer to a save replaces the draft
    if (picked === 'zones') select((s) => toggleZone(s, code));
    else if (picked === 'departements') select((s) => toggleDepartement(s, code));
    // While counting, what the area holds is not known yet: a click could do the opposite.
    else if (!isCounting) select((s) => toggleCommune(s, code, heldCodes.has(code)));
  };

  const leave = (next: Draft) => {
    if (isDirty && !confirm('Abandonner les modifications non enregistrées ?')) return;
    setMessage(null);
    open(next);
  };

  /** Send a change, then show the list as the server now has it. */
  const send = async (url: string, method: string, body: unknown, done: string, next?: (saved: AreaRow, list: AreaRow[]) => Draft) => {
    setIsBusy(true);
    setMessage(null);
    try {
      const saved = await adminFetch<AreaRow>(url, {
        method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
      });
      const list = await adminFetch<AreaRow[]>('/api/admin/areas');
      setAreas(list);
      if (next) open(next(saved, list));
      setMessage({ ok: true, text: done });
    } catch (e) {
      setMessage({ ok: false, text: errorMessage(e) });
    } finally {
      setIsBusy(false);
    }
  };

  const save = () =>
    send(
      draft.id ? `/api/admin/areas/${draft.id}` : '/api/admin/areas',
      draft.id ? 'PUT' : 'POST',
      { label: draft.label, enabled: draft.enabled, ...selection },
      draft.enabled ? 'Enregistré. La carte l’affiche dès maintenant.' : 'Enregistré, masqué sur la carte.',
      (saved) => draftOf(saved)
    );

  const remove = () => {
    if (!draft.id || !confirm(`Supprimer la zone « ${draft.label} » ? Les communes et leurs données restent.`)) return;
    void send(`/api/admin/areas/${draft.id}`, 'DELETE', undefined, 'Zone supprimée.', (_, list) => (list[0] ? draftOf(list[0]) : NEW));
  };

  const move = (index: number, by: number) => {
    if (!areas) return;
    const order = areas.map((a) => a.id);
    [order[index], order[index + by]] = [order[index + by], order[index]];
    void send('/api/admin/areas', 'PATCH', { order }, 'Ordre enregistré.');
  };

  const opened = areas?.find((a) => a.id === draft.id);
  const bounds = opened?.bounds ?? null;

  if (loadError) return <ErrorPanel message={loadError} onRetry={load} />;
  if (!areas || !zones) return <div className="animate-pulse text-gray-400">Chargement...</div>;

  return (
    <div>
      <h1 className="text-2xl font-semibold text-gray-900">Zones de la carte</h1>
      <p className="mb-6 mt-1 max-w-3xl text-sm text-gray-600">
        Chaque zone est un bouton sur la carte. Toute la France est déjà dans la base avec ses critères : une nouvelle
        zone s’affiche dès qu’elle est enregistrée, sans téléchargement.
      </p>

      {zones.features.length === 0 && (
        <div role="alert" className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          Les zones d’emploi ne sont pas encore chargées (<code>db/load-zones.ts</code>). Vous pouvez choisir des
          départements et des communes.
        </div>
      )}

      <div className="grid gap-6 xl:grid-cols-[22rem_1fr]">
        <div className="space-y-6">
          <section aria-label="Zones existantes" className="overflow-hidden rounded-lg border border-gray-200 bg-white">
            <ul className="divide-y divide-gray-200">
              {areas.map((a, i) => (
                <li key={a.id} className={`flex items-center gap-2 px-3 py-2 ${a.id === draft.id ? 'bg-blue-50' : ''}`}>
                  <button type="button" disabled={isBusy} onClick={() => leave(draftOf(a))} className="min-w-0 flex-1 text-left" aria-current={a.id === draft.id}>
                    <span className="block truncate text-sm font-medium text-gray-900">{a.label}</span>
                    <span className="block text-xs text-gray-500">
                      {number(a.communes)} communes
                      {!a.enabled ? ' · masquée' : a.communes === 0 ? ' · vide, non affichée' : i === 0 ? ' · par défaut' : ''}
                    </span>
                  </button>
                  <button type="button" disabled={isBusy || i === 0} onClick={() => move(i, -1)} aria-label={`Monter ${a.label}`} className="px-1 text-gray-500 disabled:opacity-25">↑</button>
                  <button type="button" disabled={isBusy || i === areas.length - 1} onClick={() => move(i, 1)} aria-label={`Descendre ${a.label}`} className="px-1 text-gray-500 disabled:opacity-25">↓</button>
                </li>
              ))}
            </ul>
            <button type="button" disabled={isBusy} onClick={() => leave(NEW)} className="w-full border-t border-gray-200 px-3 py-2 text-left text-sm font-medium text-blue-700 hover:bg-blue-50">
              + Nouvelle zone
            </button>
          </section>

          <form
            aria-label="Zone en cours"
            className="rounded-lg border border-gray-200 bg-white p-4"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            {/* Locked while a change is sent: the answer replaces what is in the form. */}
            <fieldset disabled={isBusy} className="space-y-4">
            <label className="block text-sm font-medium text-gray-700">
              Nom sur le bouton
              <input
                value={draft.label} maxLength={40} required placeholder="Par exemple : Auvergne"
                onChange={(e) => change({ label: e.target.value })}
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 font-normal"
              />
            </label>
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input type="checkbox" checked={draft.enabled} onChange={(e) => change({ enabled: e.target.checked })} />
              Afficher sur la carte
            </label>

            <div>
              <label className="block text-sm font-medium text-gray-700">
                Ajouter une zone d’emploi
                <input
                  list="employment-zones" placeholder="Nom de la ville principale"
                  onChange={(e) => {
                    const code = zonesByName.get(e.target.value);
                    if (!code) return;
                    e.target.value = '';
                    if (!selection.zones.includes(code)) select((s) => toggleZone(s, code));
                  }}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 font-normal"
                />
              </label>
              <datalist id="employment-zones">
                {[...zonesByName.keys()].map((nom) => <option key={nom} value={nom} />)}
              </datalist>
              <button
                type="button" disabled={selection.zones.length === 0}
                onClick={() => select((s) => addNeighbours(s, new Map([...zoneInfo].map(([c, z]) => [c, z.neighbours]))))}
                className="mt-2 text-sm text-blue-700 hover:underline disabled:text-gray-400 disabled:no-underline"
              >
                Ajouter toutes les zones voisines
              </button>
            </div>

            <Chips title="Zones d’emploi" codes={selection.zones} name={(c) => zoneInfo.get(c)?.nom ?? c} onRemove={(c) => select((s) => toggleZone(s, c))} />
            <Chips title="Départements" codes={selection.departements} name={(c) => names[c] ?? c} onRemove={(c) => select((s) => toggleDepartement(s, c))} />
            <Chips
              title="Communes ajoutées" codes={selection.added_communes} name={(c) => names[c] ?? c}
              onRemove={(c) => select((s) => ({ ...s, added_communes: s.added_communes.filter((x) => x !== c) }))}
            />
            <Chips
              title="Communes retirées" codes={selection.excluded_communes} name={(c) => names[c] ?? c}
              onRemove={(c) => select((s) => ({ ...s, excluded_communes: s.excluded_communes.filter((x) => x !== c) }))}
            />

            <p className="text-sm text-gray-600" role="status">
              {isCounting ? 'Calcul…' : problem ?? (isEmpty(selection)
                ? 'Choisissez des zones sur la carte ou par leur nom.'
                : `${number(held.features.length)} communes, ${number(population)} habitants`)}
            </p>
            {message && (
              <p role={message.ok ? 'status' : 'alert'} className={`text-sm ${message.ok ? 'text-green-700' : 'text-red-700'}`}>{message.text}</p>
            )}
            <div className="flex items-center justify-between">
              <button
                type="submit" disabled={isBusy || isCounting || !isDirty || problem !== null || isEmpty(selection)}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-700 disabled:opacity-40"
              >
                Enregistrer
              </button>
              {draft.id && (
                <button type="button" disabled={isBusy} onClick={remove} className="text-sm text-red-600 hover:underline disabled:opacity-40">Supprimer</button>
              )}
            </div>
            </fieldset>
          </form>
        </div>

        <div className="flex flex-col gap-3">
          <div role="group" aria-label="Ce qu’un clic choisit" className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-gray-600">Un clic choisit :</span>
            {LEVELS.map((l) => (
              <button
                key={l.id} type="button" aria-pressed={level === l.id} onClick={() => setLevel(l.id)}
                className={`rounded-md px-3 py-1.5 ${level === l.id ? 'bg-gray-900 text-white' : 'border border-gray-300 bg-white text-gray-700 hover:bg-gray-100'}`}
              >
                {l.label}
              </button>
            ))}
          </div>
          <AreaMap level={level} zones={zones} held={held} chosen={selection.zones} bounds={bounds} onPick={pick} />
        </div>
      </div>
    </div>
  );
}

function Chips({ title, codes, name, onRemove }: { title: string; codes: string[]; name: (code: string) => string; onRemove: (code: string) => void }) {
  if (codes.length === 0) return null;
  return (
    <div>
      <div className="text-xs font-medium text-gray-500">{title}</div>
      <ul className="mt-1 flex max-h-40 flex-wrap gap-1 overflow-y-auto">
        {codes.map((code) => (
          <li key={code} className="flex items-center gap-1 rounded-full bg-gray-100 py-0.5 pl-2.5 pr-1 text-xs text-gray-700">
            {name(code)}
            <button type="button" onClick={() => onRemove(code)} aria-label={`Retirer ${name(code)}`} className="rounded-full px-1 text-gray-500 hover:bg-gray-200">×</button>
          </li>
        ))}
      </ul>
    </div>
  );
}
