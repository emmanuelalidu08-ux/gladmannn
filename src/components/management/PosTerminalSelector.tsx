import React, { useMemo } from 'react';
import { CreditCard, Zap } from 'lucide-react';
import { POS_TERMINAL_PROVIDERS } from '../../lib/format';
import type {
  ManagementStateSnapshot,
  PosTerminal,
  PosTerminalProvider,
  SalesPointName,
} from '../../types/hotel';

export interface TerminalInputState {
  terminalId: string;
  provider: PosTerminalProvider;
  cardScheme: 'Mastercard' | 'Verve' | 'Visa';
  last4: string;
  rrn: string;
  authCode: string;
}

export function createDefaultTerminalSelection(
  state: ManagementStateSnapshot,
  salesPoint: SalesPointName
): TerminalInputState {
  const terminals = state.posTerminals || [];
  const preferred =
    terminals.find((t) => t.salesPoint === salesPoint && t.status === 'Online') ||
    terminals.find((t) => t.status === 'Online') ||
    terminals[0];

  return {
    terminalId: preferred?.terminalId || 'TID-2041',
    provider: preferred?.provider || 'Paystack Terminal',
    cardScheme: 'Mastercard',
    last4: '',
    rrn: '',
    authCode: '',
  };
}

export function toTerminalPaymentPayload(
  selection: TerminalInputState,
  state: ManagementStateSnapshot
): Record<string, unknown> {
  const term = (state.posTerminals || []).find((t) => t.terminalId === selection.terminalId);
  const cleanLast4 = selection.last4.replace(/\D/g, '').slice(-4);
  return {
    id: term?.id,
    terminalId: selection.terminalId,
    provider: term?.provider || selection.provider,
    cardScheme: selection.cardScheme,
    maskedPan: cleanLast4.length === 4 ? `**** ${cleanLast4}` : undefined,
    rrn: selection.rrn.trim() || undefined,
    authCode: selection.authCode.trim() || undefined,
  };
}

interface PosTerminalSelectorProps {
  state: ManagementStateSnapshot;
  salesPoint: SalesPointName;
  value: TerminalInputState;
  onChange: (next: TerminalInputState) => void;
  compact?: boolean;
}

export const PosTerminalSelector: React.FC<PosTerminalSelectorProps> = ({
  state,
  salesPoint,
  value,
  onChange,
  compact = false,
}) => {
  const terminals = useMemo<PosTerminal[]>(() => {
    const all = state.posTerminals || [];
    const matching = all.filter((t) => t.salesPoint === salesPoint);
    const others = all.filter((t) => t.salesPoint !== salesPoint);
    return [...matching, ...others];
  }, [state.posTerminals, salesPoint]);

  const selectedTerminal = useMemo(
    () => terminals.find((t) => t.terminalId === value.terminalId),
    [terminals, value.terminalId]
  );

  const handleSelectTerminal = (tid: string) => {
    const found = terminals.find((t) => t.terminalId === tid);
    onChange({
      ...value,
      terminalId: tid,
      provider: found?.provider || value.provider,
    });
  };

  const handleSimulateTap = () => {
    const rrnSuffix = String(Math.floor(100000 + Math.random() * 899999));
    const auth = String(Math.floor(100000 + Math.random() * 899999));
    const last4 = String(Math.floor(1000 + Math.random() * 8999));
    onChange({
      ...value,
      rrn: `002611${rrnSuffix}`,
      authCode: auth,
      last4: value.last4.trim() || last4,
    });
  };

  return (
    <div
      className={`border border-slate-200 bg-[#F8F9FA] rounded-md ${
        compact ? 'p-2.5 space-y-2' : 'p-3 space-y-2.5'
      } text-xs`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-semibold text-[#0B192C]">
          <CreditCard className="w-3.5 h-3.5 text-[#A8802B]" />
          POS Terminal Payment Capture
        </span>
        <button
          type="button"
          onClick={handleSimulateTap}
          className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#0B192C] hover:bg-[#132844] text-white rounded text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Zap className="w-3 h-3 text-[#D6B265]" />
          Capture Card Tap
        </button>
      </div>

      {selectedTerminal?.status === 'Maintenance' && (
        <div className="px-2.5 py-1.5 bg-rose-50 border border-rose-200 rounded text-[11px] text-rose-800 font-medium">
          Terminal {selectedTerminal.terminalId} ({selectedTerminal.label}) is currently in Maintenance. Select an Online terminal.
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div>
          <label className="block text-[11px] text-slate-600 mb-1">Registered Terminal</label>
          <select
            value={value.terminalId}
            onChange={(e) => handleSelectTerminal(e.target.value)}
            className="w-full h-9 px-2 border border-slate-300 rounded bg-white text-xs font-medium text-[#0B192C]"
          >
            {terminals.length === 0 ? (
              <option value="TID-2041">TID-2041 · Paystack Terminal</option>
            ) : (
              terminals.map((t) => (
                <option key={t.id} value={t.terminalId} disabled={t.status === 'Maintenance'}>
                  {t.terminalId} · {t.label} ({t.salesPoint}) [{t.status}]
                </option>
              ))
            )}
          </select>
        </div>

        <div>
          <label className="block text-[11px] text-slate-600 mb-1">Acquirer / Gateway</label>
          <select
            value={selectedTerminal?.provider || value.provider}
            disabled={Boolean(selectedTerminal)}
            onChange={(e) => onChange({ ...value, provider: e.target.value as PosTerminalProvider })}
            className="w-full h-9 px-2 border border-slate-300 rounded bg-white disabled:bg-slate-100 text-xs text-[#0B192C]"
          >
            {POS_TERMINAL_PROVIDERS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div>
          <label className="block text-[11px] text-slate-600 mb-1">Card Scheme</label>
          <select
            value={value.cardScheme}
            onChange={(e) =>
              onChange({
                ...value,
                cardScheme: e.target.value as 'Mastercard' | 'Verve' | 'Visa',
              })
            }
            className="w-full h-8 px-2 border border-slate-300 rounded bg-white text-[11px]"
          >
            <option value="Mastercard">Mastercard</option>
            <option value="Verve">Verve</option>
            <option value="Visa">Visa</option>
          </select>
        </div>

        <div>
          <label className="block text-[11px] text-slate-600 mb-1">Card Last 4</label>
          <input
            type="text"
            maxLength={4}
            placeholder="4812"
            value={value.last4}
            onChange={(e) => onChange({ ...value, last4: e.target.value.replace(/\D/g, '').slice(0, 4) })}
            className="w-full h-8 px-2 border border-slate-300 rounded bg-white font-mono text-[11px]"
          />
        </div>

        <div>
          <label className="block text-[11px] text-slate-600 mb-1">RRN (Optional)</label>
          <input
            type="text"
            placeholder="Auto-assign"
            value={value.rrn}
            onChange={(e) => onChange({ ...value, rrn: e.target.value })}
            className="w-full h-8 px-2 border border-slate-300 rounded bg-white font-mono text-[11px]"
          />
        </div>

        <div>
          <label className="block text-[11px] text-slate-600 mb-1">Auth Code</label>
          <input
            type="text"
            placeholder="Auto-assign"
            value={value.authCode}
            onChange={(e) => onChange({ ...value, authCode: e.target.value })}
            className="w-full h-8 px-2 border border-slate-300 rounded bg-white font-mono text-[11px]"
          />
        </div>
      </div>
    </div>
  );
};
