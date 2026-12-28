import { useCallback, useEffect, useState } from 'react';
import {
  Monitor, Send, Shield, ShieldOff, PauseCircle, PlayCircle, Lock, AlertTriangle,
  History, RotateCcw, Database, Download, X, Check,
} from 'lucide-react';

// Team tab → "Dashboard access" (invite team members to this desktop dashboard with
// per-tab permissions) and "Safety & recovery" (activity trail, recycle bin, backups).
// Every permission shown here is enforced by the server, not just hidden in the UI.

const STATUS_STYLE = {
  accepted: 'bg-green-100 text-green-700',
  pending: 'bg-amber-100 text-amber-700',
  suspended: 'bg-gray-200 text-gray-600',
};
const STATUS_LABEL = { accepted: 'Has access', pending: 'Invite pending', suspended: 'Paused' };

function fmt(ts) {
  if (!ts) return '—';
  try { return new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); } catch { return '—'; }
}

// ───────────────────────── Permission editor modal ─────────────────────────
function PermissionModal({ employee, staff, config, onClose, onSave, saving }) {
  const [template, setTemplate] = useState(staff?.template || 'sales');
  const [perms, setPerms] = useState(staff?.permissions || (config.templates.find(t => t.id === 'sales')?.permissions ?? {}));

  const pickTemplate = (id) => {
    setTemplate(id);
    const t = config.templates.find(x => x.id === id);
    if (t && id !== 'custom') setPerms({ ...t.permissions });
  };
  const toggle = (key) => {
    setTemplate('custom');
    setPerms(p => {
      const next = { ...p };
      if (next[key]) delete next[key]; else next[key] = true;
      return next;
    });
  };
  const selectedCount = Object.keys(perms).length;
  const isEdit = !!staff;

  return (
    <div className="fixed inset-0 bg-black/50 z-[9999] flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="p-5 border-b border-gray-200 flex items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-bold text-gray-900">{isEdit ? 'Dashboard permissions' : 'Invite to the dashboard'}</h3>
            <p className="text-sm text-gray-500">{employee.name} · {employee.email}</p>
          </div>
          <button onClick={onClose} className="p-1 text-gray-400 hover:text-gray-600"><X className="w-5 h-5" /></button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5">
          <div>
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Start from a template</p>
            <div className="grid sm:grid-cols-3 gap-2">
              {config.templates.map(t => (
                <button key={t.id} type="button" onClick={() => pickTemplate(t.id)}
                  className={`text-left p-3 rounded-xl border-2 transition ${template === t.id ? 'border-amber-500 bg-amber-50' : 'border-gray-200 hover:border-gray-300'}`}>
                  <p className="font-semibold text-gray-900 text-sm">{t.label}</p>
                  <p className="text-xs text-gray-500 mt-1">{t.description}</p>
                </button>
              ))}
            </div>
          </div>

          <div>
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">What they can do, tab by tab</p>
            <div className="space-y-2">
              {config.tabs.map(tab => {
                const grantable = tab.subs.filter(s => !s.locked);
                const allLocked = grantable.length === 0;
                const anyOn = tab.subs.some(s => perms[s.key]);
                return (
                  <div key={tab.id} className={`rounded-xl border ${anyOn ? 'border-amber-300 bg-amber-50/40' : 'border-gray-200'} ${allLocked ? 'opacity-60' : ''}`}>
                    <div className="px-3 py-2 flex items-center gap-2">
                      {allLocked ? <Lock className="w-4 h-4 text-gray-400" /> : <Check className={`w-4 h-4 ${anyOn ? 'text-amber-600' : 'text-gray-300'}`} />}
                      <span className="font-semibold text-sm text-gray-900">{tab.label}</span>
                      {allLocked && <span className="text-xs text-gray-400">Owner only</span>}
                    </div>
                    {!allLocked && (
                      <div className="px-3 pb-3 grid gap-1.5">
                        {tab.subs.map(s => (
                          <label key={s.key} className={`flex items-start gap-2 text-sm ${s.locked ? 'text-gray-400' : 'text-gray-700 cursor-pointer'}`}>
                            <input type="checkbox" className="mt-0.5" disabled={s.locked} checked={!!perms[s.key]} onChange={() => toggle(s.key)} />
                            <span>
                              {s.label}
                              {s.danger && <AlertTriangle className="inline w-3.5 h-3.5 text-red-500 ml-1 -mt-0.5" />}
                            </span>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <p className="text-xs text-gray-400 mt-2">
              Owner-only tabs (billing, payment settings, team, website, campaigns, settings) can't be shared yet. Anything deleted can be restored from Recently deleted below.
            </p>
          </div>
        </div>

        <div className="p-4 border-t border-gray-200 flex items-center justify-between gap-3">
          <span className="text-xs text-gray-500">{selectedCount} permission{selectedCount === 1 ? '' : 's'} selected</span>
          <div className="flex gap-2">
            <button onClick={onClose} className="px-4 py-2 text-sm font-semibold text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200">Cancel</button>
            <button disabled={saving || selectedCount === 0} onClick={() => onSave({ template, permissions: perms })}
              className="px-4 py-2 text-sm font-semibold text-white bg-gradient-to-r from-amber-600 to-orange-600 rounded-lg hover:shadow disabled:opacity-50">
              {saving ? 'Saving…' : isEdit ? 'Save permissions' : 'Send invite'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ───────────────────────── Dashboard access list ─────────────────────────
export function DashboardAccessSection({ employees, apiUrl, authFetch }) {
  const [staff, setStaff] = useState([]);
  const [config, setConfig] = useState(null);
  const [modal, setModal] = useState(null); // { employee, staff? }
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async () => {
    try {
      const [s, c] = await Promise.all([
        authFetch(`${apiUrl}/api/staff`).then(r => r.json()),
        authFetch(`${apiUrl}/api/staff/config`).then(r => r.json()),
      ]);
      setStaff(s.staff || []);
      setConfig(c);
    } catch (e) { console.error('Staff load failed', e); }
  }, [apiUrl, authFetch]);

  useEffect(() => { load(); }, [load]);

  const byEmployee = Object.fromEntries(staff.filter(s => s.employeeId).map(s => [s.employeeId, s]));

  const save = async ({ template, permissions }) => {
    setSaving(true);
    try {
      const { employee, staff: existing } = modal;
      // Accepted or paused people already have a login, so this edits it; a pending one gets a fresh invite.
      const isEdit = !!existing && existing.status !== 'pending';
      const res = isEdit
        ? await authFetch(`${apiUrl}/api/staff/${existing.id}`, { method: 'PUT', body: JSON.stringify({ template, permissions }) })
        : await authFetch(`${apiUrl}/api/staff/invite`, { method: 'POST', body: JSON.stringify({ employeeId: employee.id, template, permissions }) });
      const data = await res.json();
      if (!res.ok) { alert(data.error || 'Something went wrong'); return; }
      if (data.inviteUrl) prompt(data.message, data.inviteUrl); else if (!isEdit) alert(data.message || 'Invite sent');
      setModal(null);
      load();
    } finally { setSaving(false); }
  };

  const act = async (s, kind) => {
    const name = s.name;
    if (kind === 'remove' && !confirm(`Remove ${name}'s dashboard access? They'll be signed out immediately and need a new invite to come back.`)) return;
    setBusyId(s.id);
    try {
      const res = kind === 'remove'
        ? await authFetch(`${apiUrl}/api/staff/${s.id}`, { method: 'DELETE' })
        : await authFetch(`${apiUrl}/api/staff/${s.id}`, { method: 'PUT', body: JSON.stringify({ active: kind === 'resume' }) });
      if (!res.ok) alert((await res.json()).error || 'Failed');
      load();
    } finally { setBusyId(null); }
  };

  if (!config) return null;
  const list = employees.filter(e => e.active !== false);

  return (
    <div className="mt-8 bg-white rounded-xl border border-gray-200 p-5">
      <div className="flex items-center gap-2 mb-1">
        <Monitor className="w-5 h-5 text-amber-600" />
        <h3 className="font-bold text-gray-900">Dashboard access</h3>
      </div>
      <p className="text-sm text-gray-500 mb-4">
        Give a team member their own login to this desktop dashboard, limited to the tabs you choose. They sign in from the normal SORCE login page.
      </p>
      <div className="divide-y divide-gray-100">
        {list.map(emp => {
          const s = byEmployee[emp.id];
          return (
            <div key={emp.id} className="py-3 flex items-center justify-between gap-3 flex-wrap">
              <div className="min-w-0">
                <p className="font-medium text-gray-900 text-sm">{emp.name}</p>
                <p className="text-xs text-gray-500 break-all">{emp.email || <span className="italic text-gray-400">No email — add one to invite</span>}</p>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                {s && <span className={`px-2.5 py-1 rounded-full text-xs font-semibold ${STATUS_STYLE[s.status]}`}>{STATUS_LABEL[s.status]}{s.template && s.status !== 'pending' ? ` · ${config.templates.find(t => t.id === s.template)?.label || s.template}` : ''}</span>}
                {s && s.lastLoginAt && <span className="text-xs text-gray-400">Last in {fmt(s.lastLoginAt)}</span>}
                {(!s || s.status === 'pending') && (
                  <button disabled={!emp.email} onClick={() => setModal({ employee: emp, staff: s })}
                    className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-amber-700 bg-amber-50 rounded-lg hover:bg-amber-100 disabled:opacity-50">
                    <Send className="w-3.5 h-3.5" />{s ? 'Resend invite' : 'Invite to dashboard'}
                  </button>
                )}
                {s && s.status !== 'pending' && (
                  <button onClick={() => setModal({ employee: emp, staff: s })}
                    className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-purple-700 bg-purple-50 rounded-lg hover:bg-purple-100">
                    <Shield className="w-3.5 h-3.5" />Permissions
                  </button>
                )}
                {s && s.status === 'accepted' && (
                  <button disabled={busyId === s.id} onClick={() => act(s, 'pause')} className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200">
                    <PauseCircle className="w-3.5 h-3.5" />Pause
                  </button>
                )}
                {s && s.status === 'suspended' && (
                  <button disabled={busyId === s.id} onClick={() => act(s, 'resume')} className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-green-700 bg-green-50 rounded-lg hover:bg-green-100">
                    <PlayCircle className="w-3.5 h-3.5" />Resume
                  </button>
                )}
                {s && (
                  <button disabled={busyId === s.id} onClick={() => act(s, 'remove')} className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-red-600 bg-red-50 rounded-lg hover:bg-red-100">
                    <ShieldOff className="w-3.5 h-3.5" />Remove
                  </button>
                )}
              </div>
            </div>
          );
        })}
        {list.length === 0 && <p className="text-sm text-gray-400 italic py-2">Add a team member above first.</p>}
      </div>

      {modal && (
        <PermissionModal
          employee={modal.employee}
          staff={modal.staff && modal.staff.status !== 'pending' ? modal.staff : null}
          config={config}
          saving={saving}
          onClose={() => setModal(null)}
          onSave={save}
        />
      )}
    </div>
  );
}

// ───────────────────────── Safety & recovery ─────────────────────────
const ENTITY_LABEL = { booking: 'Booking', lead: 'Lead', customer: 'Customer' };

export function SafetyAndRecovery({ apiUrl, authFetch }) {
  const [tab, setTab] = useState('deleted');
  const [deleted, setDeleted] = useState([]);
  const [activity, setActivity] = useState([]);
  const [backups, setBackups] = useState([]);
  const [keepDays, setKeepDays] = useState(30);
  const [busy, setBusy] = useState(null);
  const [msg, setMsg] = useState('');

  const load = useCallback(async () => {
    try {
      if (tab === 'deleted') setDeleted((await authFetch(`${apiUrl}/api/staff/recycle-bin/list`).then(r => r.json())).items || []);
      if (tab === 'activity') setActivity((await authFetch(`${apiUrl}/api/staff/activity/log?limit=150`).then(r => r.json())).activity || []);
      if (tab === 'backups') {
        const d = await authFetch(`${apiUrl}/api/staff/backups/list`).then(r => r.json());
        setBackups(d.backups || []); setKeepDays(d.keepDays || 30);
      }
    } catch (e) { console.error(e); }
  }, [tab, apiUrl, authFetch]);
  useEffect(() => { load(); }, [load]);

  const restore = async (item) => {
    setBusy(`r${item.id}`); setMsg('');
    try {
      const res = await authFetch(`${apiUrl}/api/staff/recycle-bin/${item.id}/restore`, { method: 'POST' });
      const d = await res.json();
      setMsg(res.ok ? `Restored ${ENTITY_LABEL[d.entity] || 'item'}: ${d.label}. Refresh the calendar to see it.` : (d.error || 'Could not restore'));
      load();
    } finally { setBusy(null); }
  };

  const makeBackup = async () => {
    setBusy('new'); setMsg('');
    try {
      const res = await authFetch(`${apiUrl}/api/staff/backups/create`, { method: 'POST' });
      const d = await res.json();
      setMsg(res.ok ? 'Backup saved.' : (d.error || 'Backup failed'));
      load();
    } finally { setBusy(null); }
  };

  const restoreMissing = async (b) => {
    if (!confirm(`Put back any bookings, customers and leads that are in the ${fmt(b.created_at)} backup but missing now? Nothing that still exists will be changed.`)) return;
    setBusy(`m${b.id}`); setMsg('');
    try {
      const res = await authFetch(`${apiUrl}/api/staff/backups/${b.id}/restore-missing`, { method: 'POST', body: JSON.stringify({}) });
      const d = await res.json();
      setMsg(res.ok ? `Restored ${d.restored.bookings} booking(s), ${d.restored.customers} customer(s), ${d.restored.leads} lead(s).` : (d.error || 'Restore failed'));
    } finally { setBusy(null); }
  };

  const download = async (b) => {
    const res = await authFetch(`${apiUrl}/api/staff/backups/${b.id}/download`);
    if (!res.ok) return setMsg('Download failed');
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url; a.download = `sorce-backup-${new Date(b.created_at).toISOString().slice(0, 10)}.json.gz`; a.click();
    URL.revokeObjectURL(url);
  };

  const tabs = [
    { id: 'deleted', label: 'Recently deleted', Icon: RotateCcw },
    { id: 'activity', label: 'Team activity', Icon: History },
    { id: 'backups', label: 'Backups', Icon: Database },
  ];

  return (
    <div className="mt-6 bg-white rounded-xl border border-gray-200 p-5">
      <div className="flex items-center gap-2 mb-1">
        <Shield className="w-5 h-5 text-blue-600" />
        <h3 className="font-bold text-gray-900">Safety & recovery</h3>
      </div>
      <p className="text-sm text-gray-500 mb-4">Everything a team member deletes is kept here so you can put it back, and every change they make is logged.</p>
      <div className="flex gap-1 border-b border-gray-200 mb-4 overflow-x-auto">
        {tabs.map(({ id, label, Icon }) => (
          <button key={id} onClick={() => { setTab(id); setMsg(''); }}
            className={`flex items-center gap-1.5 px-4 py-2 text-sm font-semibold whitespace-nowrap ${tab === id ? 'text-blue-600 border-b-2 border-blue-600' : 'text-gray-500 hover:text-gray-800'}`}>
            <Icon className="w-4 h-4" />{label}
          </button>
        ))}
      </div>
      {msg && <p className="text-sm text-blue-700 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2 mb-3">{msg}</p>}

      {tab === 'deleted' && (
        deleted.length === 0 ? <p className="text-sm text-gray-400 italic">Nothing has been deleted recently.</p> : (
          <div className="divide-y divide-gray-100">
            {deleted.map(it => (
              <div key={it.id} className="py-2.5 flex items-center justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-gray-900 truncate"><span className="text-xs font-semibold text-gray-500 mr-2">{ENTITY_LABEL[it.entity] || it.entity}</span>{it.label}</p>
                  <p className="text-xs text-gray-500">Deleted by {it.deleted_by_name || it.deleted_by_type} · {fmt(it.deleted_at)}</p>
                </div>
                <button disabled={busy === `r${it.id}`} onClick={() => restore(it)}
                  className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-green-700 bg-green-50 rounded-lg hover:bg-green-100 disabled:opacity-50">
                  <RotateCcw className="w-3.5 h-3.5" />{busy === `r${it.id}` ? 'Restoring…' : 'Restore'}
                </button>
              </div>
            ))}
          </div>
        )
      )}

      {tab === 'activity' && (
        activity.length === 0 ? <p className="text-sm text-gray-400 italic">No activity yet.</p> : (
          <div className="divide-y divide-gray-100 max-h-96 overflow-y-auto">
            {activity.map(a => (
              <div key={a.id} className="py-2 flex items-start justify-between gap-3 text-sm">
                <div className="min-w-0">
                  <span className="font-medium text-gray-900">{a.actor_name || a.actor_type}</span>{' '}
                  <span className={a.action.startsWith('Blocked') ? 'text-red-600' : 'text-gray-700'}>{a.action}</span>
                  {a.entity_id && a.entity && <span className="text-gray-400"> · {a.entity} #{a.entity_id}</span>}
                  {a.status_code >= 400 && !a.action.startsWith('Blocked') && <span className="text-red-500 text-xs"> (failed)</span>}
                </div>
                <span className="text-xs text-gray-400 whitespace-nowrap">{fmt(a.created_at)}</span>
              </div>
            ))}
          </div>
        )
      )}

      {tab === 'backups' && (
        <div>
          <div className="flex items-center justify-between gap-3 flex-wrap mb-3">
            <p className="text-xs text-gray-500">A copy of your bookings, customers, leads, services and invoices is saved every night and kept {keepDays} days.</p>
            <button onClick={makeBackup} disabled={busy === 'new'} className="px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50">
              {busy === 'new' ? 'Saving…' : 'Back up now'}
            </button>
          </div>
          {backups.length === 0 ? <p className="text-sm text-gray-400 italic">No backups yet — the first one is taken tonight, or press “Back up now”.</p> : (
            <div className="divide-y divide-gray-100">
              {backups.map(b => (
                <div key={b.id} className="py-2.5 flex items-center justify-between gap-3 flex-wrap text-sm">
                  <div>
                    <p className="font-medium text-gray-900">{fmt(b.created_at)} <span className="text-xs text-gray-400">· {b.kind}</span></p>
                    <p className="text-xs text-gray-500">{b.row_counts?.bookings ?? 0} bookings · {b.row_counts?.customers ?? 0} customers · {b.row_counts?.leads ?? 0} leads · {Math.round((b.size_bytes || 0) / 1024)} KB</p>
                  </div>
                  <div className="flex gap-2">
                    <button onClick={() => download(b)} className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200"><Download className="w-3.5 h-3.5" />Download</button>
                    <button disabled={busy === `m${b.id}`} onClick={() => restoreMissing(b)} className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-green-700 bg-green-50 rounded-lg hover:bg-green-100 disabled:opacity-50"><RotateCcw className="w-3.5 h-3.5" />{busy === `m${b.id}` ? 'Restoring…' : 'Restore missing'}</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

