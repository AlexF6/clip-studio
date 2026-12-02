import React, { useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { Copy } from '../i18n';

interface DictionaryModalProps {
  rules: Record<string, string>;
  onSave: (rules: Record<string, string>) => void;
  onClose: () => void;
  copy: Copy;
}

export const DictionaryModal: React.FC<DictionaryModalProps> = ({ rules, onSave, onClose, copy }) => {
  const [rows, setRows] = useState<Array<{ from: string; to: string }>>(() => {
    const entries = Object.entries(rules).map(([from, to]) => ({ from, to }));
    return entries.length ? entries : [{ from: '', to: '' }];
  });

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const out: Record<string, string> = {};
    for (const r of rows) {
      if (r.from.trim()) out[r.from.trim()] = r.to.trim();
    }
    onSave(out);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="modal-panel" onClick={(e) => e.stopPropagation()} onSubmit={handleSave}>
        <div>
          <h3 style={{ margin: 0, fontSize: 15 }}>{copy.dictTitle}</h3>
          <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--ink-secondary)' }}>{copy.dictHelp}</p>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 30px', gap: 6, fontSize: 11, color: 'var(--ink-muted)' }}>
          <span>{copy.dictFrom}</span>
          <span>{copy.dictTo}</span>
          <span />
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 240, overflowY: 'auto' }}>
          {rows.map((row, idx) => (
            <div key={idx} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 30px', gap: 6 }}>
              <input
                className="c-input"
                value={row.from}
                placeholder="chat gpt"
                onChange={(e) => {
                  const next = [...rows];
                  next[idx] = { ...next[idx], from: e.target.value };
                  setRows(next);
                }}
              />
              <input
                className="c-input"
                value={row.to}
                placeholder="ChatGPT"
                onChange={(e) => {
                  const next = [...rows];
                  next[idx] = { ...next[idx], to: e.target.value };
                  setRows(next);
                }}
              />
              <button
                type="button"
                className="c-btn ghost sm danger"
                onClick={() => setRows(rows.filter((_, i) => i !== idx))}
                aria-label="Remove"
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>

        <button
          type="button"
          className="c-btn ghost sm"
          style={{ alignSelf: 'flex-start' }}
          onClick={() => setRows([...rows, { from: '', to: '' }])}
        >
          {copy.addRule}
        </button>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
          <button type="button" className="c-btn ghost" onClick={onClose}>
            {copy.cancel}
          </button>
          <button type="submit" className="c-btn brass">
            {copy.save}
          </button>
        </div>
      </form>
    </div>
  );
};
