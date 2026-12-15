// Settings → Checklist: thresholds, and your own wording of every item.
import { useState } from 'react';
import { blankChecklist, canDelete, DEFAULT_SETTINGS, LISTS, newItemId, type ChecklistItem, type ChecklistSettings, type ListId } from '../lib/checklist';
import { useChecklist } from './useChecklist';

const NO_AUTO = {};

const SETTING_ROWS: { key: keyof ChecklistSettings; name: string; hint: string; unit: string; min: number; max: number }[] = [
  { key: 'concernsForNoGo', name: 'Concerns for NO-GO', hint: 'This many concerns (or more) makes it NO-GO', unit: '', min: 1, max: 30 },
  { key: 'imsafeMaxAgeHours', name: 'Redo IMSAFE after', hint: 'Older than this, the checklist counts as incomplete', unit: 'h', min: 1, max: 24 },
];

export function ChecklistEditor() {
  const { data, edit } = useChecklist(NO_AUTO);
  const [list, setList] = useState<ListId>('imsafe');
  if (!data) return null;

  const setSetting = (key: keyof ChecklistSettings, v: number, min: number, max: number) => {
    if (!Number.isFinite(v)) return;
    edit((d) => ({ ...d, settings: { ...d.settings, [key]: Math.min(max, Math.max(min, Math.round(v))) } }));
  };
  const items = data.items.filter((i) => i.list === list);
  const change = (id: string, patch: Partial<ChecklistItem>) => edit((d) => ({ ...d, items: d.items.map((i) => (i.id === id ? { ...i, ...patch } : i)) }));
  const move = (id: string, by: -1 | 1) => edit((d) => {
    const mine = d.items.filter((i) => i.list === list);
    const k = mine.findIndex((i) => i.id === id);
    const j = k + by;
    if (j < 0 || j >= mine.length) return d;
    [mine[k], mine[j]] = [mine[j], mine[k]];
    return { ...d, items: [...d.items.filter((i) => i.list !== list), ...mine] };
  });
  const remove = (id: string) => edit((d) => {
    const answers = { ...d.answers };
    delete answers[id];
    return { ...d, items: d.items.filter((i) => i.id !== id), answers };
  });
  const add = () => edit((d) => ({
    ...d,
    items: [...d.items, { id: newItemId(), list, title: 'New item', prompt: '', ...(list === 'imsafe' ? { letter: '•', help: '' } : {}) }],
  }));
  const reset = () => {
    if (!confirm('Put every checklist item back to the original wording? Your answers on changed items will be cleared.')) return;
    edit((d) => ({ ...blankChecklist(), settings: d.settings, cancelBy: d.cancelBy, answers: Object.fromEntries(Object.entries(d.answers).filter(([id]) => blankChecklist().items.some((i) => i.id === id))) }));
  };

  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }} aria-labelledby="cl-h">
      <h2 id="cl-h" className="t-h3">PAVE and IMSAFE checklist</h2>
      <div className="card" style={{ padding: '4px 16px' }}>
        {SETTING_ROWS.map((r) => (
          <div className="min-row" key={r.key}>
            <label htmlFor={`cl-${r.key}`} style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <span style={{ fontWeight: 700 }}>{r.name}</span>
              <span className="t-sm mut">{r.hint}</span>
            </label>
            <div className="stepper">
              <button type="button" className="ib" aria-label={`Decrease ${r.name}`} onClick={() => setSetting(r.key, data.settings[r.key] - 1, r.min, r.max)}>−</button>
              <input id={`cl-${r.key}`} className="inp num" type="number" min={r.min} max={r.max} value={data.settings[r.key]} onChange={(e) => setSetting(r.key, e.target.valueAsNumber, r.min, r.max)} />
              <span className="t-sm mut" style={{ width: 22 }}>{r.unit}</span>
              <button type="button" className="ib" aria-label={`Increase ${r.name}`} onClick={() => setSetting(r.key, data.settings[r.key] + 1, r.min, r.max)}>+</button>
            </div>
          </div>
        ))}
      </div>
      <p className="t-sm mut">
        Any Not fit / No-go item is always NO-GO. Defaults: {DEFAULT_SETTINGS.concernsForNoGo} concerns, redo IMSAFE after {DEFAULT_SETTINGS.imsafeMaxAgeHours} h.
      </p>

      <div className="card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="tabs" role="tablist" aria-label="Checklist">
          {LISTS.map((l) => (
            <button key={l.id} type="button" role="tab" aria-selected={list === l.id} className={`tab ${list === l.id ? 'on' : ''}`} onClick={() => setList(l.id)}>
              {l.id === 'imsafe' ? 'IMSAFE' : `${l.letter} · ${l.name}`}
            </button>
          ))}
        </div>
        <ul>
          {items.map((i, k) => (
            <li key={i.id} className="edit-row" style={{ opacity: i.off ? 0.55 : 1 }}>
              {list === 'imsafe'
                ? <input className="inp" style={{ minHeight: 44, padding: 0, textAlign: 'center', fontWeight: 800 }} aria-label="Letter" maxLength={2} value={i.letter ?? ''} onChange={(e) => change(i.id, { letter: e.target.value.toUpperCase() })} />
                : <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <button type="button" className="ib" style={{ width: 40, height: 30 }} aria-label="Move up" disabled={k === 0} onClick={() => move(i.id, -1)}>↑</button>
                    <button type="button" className="ib" style={{ width: 40, height: 30 }} aria-label="Move down" disabled={k === items.length - 1} onClick={() => move(i.id, 1)}>↓</button>
                  </span>}
              <span style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
                <input className="inp" style={{ minHeight: 44, fontWeight: 700 }} aria-label="Item" value={i.title} onChange={(e) => change(i.id, { title: e.target.value })} />
                <input className="inp" style={{ minHeight: 40, fontSize: 15 }} aria-label="Prompt question" placeholder="Prompt question" value={i.prompt} onChange={(e) => change(i.id, { prompt: e.target.value })} />
                {list === 'imsafe' && <input className="inp" style={{ minHeight: 40, fontSize: 15 }} aria-label="Help line" placeholder="Help line (optional)" value={i.help ?? ''} onChange={(e) => change(i.id, { help: e.target.value })} />}
                {i.auto && <span className="t-sm mut">Fills itself in. It can be switched off but not deleted.</span>}
              </span>
              <span style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-end' }}>
                {list === 'imsafe' && (
                  <span style={{ display: 'flex', gap: 2 }}>
                    <button type="button" className="ib" style={{ width: 36, height: 36 }} aria-label="Move up" disabled={k === 0} onClick={() => move(i.id, -1)}>↑</button>
                    <button type="button" className="ib" style={{ width: 36, height: 36 }} aria-label="Move down" disabled={k === items.length - 1} onClick={() => move(i.id, 1)}>↓</button>
                  </span>
                )}
                {canDelete(i)
                  ? <button type="button" className="btn btn-d btn-sm" onClick={() => confirm(`Remove “${i.title}”?`) && remove(i.id)}>Remove</button>
                  : <label className="t-sm" style={{ display: 'flex', gap: 6, alignItems: 'center', fontWeight: 600 }}>
                      <input type="checkbox" className="tog" checked={!i.off} onChange={(e) => change(i.id, { off: !e.target.checked })} />On
                    </label>}
              </span>
            </li>
          ))}
        </ul>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-s btn-sm" onClick={add}>+ Add item</button>
          <button type="button" className="btn btn-g btn-sm" onClick={reset}>Reset items to defaults</button>
        </div>
      </div>
    </section>
  );
}
