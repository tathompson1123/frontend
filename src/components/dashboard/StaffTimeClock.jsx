import { useCallback, useEffect, useState } from 'react';
import { Clock, Coffee, LogIn, LogOut } from 'lucide-react';

const hms = (sec) => {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m ${String(s % 60).padStart(2, '0')}s`;
};

// Team-member time clock for the Overview tab. Hours go to the same payroll records as the
// mobile app. The server decides whose hours these are (the signed-in person's), never us.
export default function StaffTimeClock({ apiUrl, authFetch }) {
  const [st, setSt] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);

  const call = useCallback(async (path, method = 'GET', body) => {
    setBusy(true); setErr('');
    try {
      const res = await authFetch(`${apiUrl}/api/staff-auth/time/${path}`, { method, body: body ? JSON.stringify(body) : undefined });
      const d = await res.json();
      if (!res.ok) setErr(d.error || 'Something went wrong'); else setSt({ ...d.status, at: Date.now() });
    } catch { setErr('Network error'); } finally { setBusy(false); }
  }, [apiUrl, authFetch]);

  useEffect(() => { call('status'); }, [call]);
  // Live counter between server refreshes.
  useEffect(() => { const t = setInterval(() => setTick(x => x + 1), 1000); return () => clearInterval(t); }, []);

  const drift = st && st.at ? (Date.now() - st.at) / 1000 : 0;
  void tick;
  const worked = st?.clockedIn ? st.workedSeconds + (st.onBreak ? 0 : drift) : 0;
  const onBreakFor = st?.onBreak ? st.breakSeconds + drift : 0;

  return (
    <div className="bg-white rounded-xl border border-gray-200 p-5 mb-6 max-w-xl">
      <div className="flex items-center gap-2 mb-3">
        <Clock className="w-5 h-5 text-amber-600" />
        <h3 className="font-bold text-gray-900">Time clock</h3>
        {st?.clockedIn && (
          <span className={`ml-auto px-2.5 py-1 rounded-full text-xs font-semibold ${st.onBreak ? 'bg-amber-100 text-amber-700' : 'bg-green-100 text-green-700'}`}>
            {st.onBreak ? `On ${st.breakType} break` : 'Clocked in'}
          </span>
        )}
      </div>
      {!st && !err && <p className="text-sm text-gray-400">Loading…</p>}
      {st && !st.clockedIn && (
        <button disabled={busy} onClick={() => call('clock-in', 'POST')}
          className="flex items-center gap-2 px-5 py-2.5 bg-green-600 text-white rounded-lg font-semibold hover:bg-green-700 disabled:opacity-60">
          <LogIn className="w-4 h-4" />Clock in
        </button>
      )}
      {st?.clockedIn && (
        <>
          <p className="text-3xl font-bold text-gray-900 tabular-nums">{hms(worked)}</p>
          <p className="text-xs text-gray-500 mb-4">
            worked since {new Date(st.clockInAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
            {st.onBreak && ` · on break ${hms(onBreakFor)}`}
          </p>
          <div className="flex flex-wrap gap-2">
            {st.onBreak ? (
              <button disabled={busy} onClick={() => call('break/end', 'POST')} className="flex items-center gap-2 px-4 py-2 bg-amber-500 text-white rounded-lg font-semibold hover:bg-amber-600 disabled:opacity-60"><Coffee className="w-4 h-4" />End break</button>
            ) : (
              <>
                <button disabled={busy} onClick={() => call('break/start', 'POST', { type: 'paid' })} className="flex items-center gap-2 px-4 py-2 bg-gray-100 text-gray-800 rounded-lg font-semibold hover:bg-gray-200 disabled:opacity-60"><Coffee className="w-4 h-4" />Paid break</button>
                <button disabled={busy} onClick={() => call('break/start', 'POST', { type: 'unpaid' })} className="px-4 py-2 bg-gray-100 text-gray-800 rounded-lg font-semibold hover:bg-gray-200 disabled:opacity-60">Unpaid break</button>
              </>
            )}
            <button disabled={busy} onClick={() => { if (confirm('Clock out now?')) call('clock-out', 'POST'); }}
              className="flex items-center gap-2 px-4 py-2 bg-red-600 text-white rounded-lg font-semibold hover:bg-red-700 disabled:opacity-60 ml-auto"><LogOut className="w-4 h-4" />Clock out</button>
          </div>
        </>
      )}
      {err && <p className="text-sm text-red-600 mt-3">{err}</p>}
    </div>
  );
}
